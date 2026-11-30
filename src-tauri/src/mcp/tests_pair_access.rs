//! `sshorus-mcp pair --access …` de punta a punta: lo pedido solo son los valores de partida del diálogo, no se
//! contesta qué servidores hay, nunca toca «Aceptar automáticamente» y queda en el registro junto a lo concedido.

use super::pairing_flow::{request, start, Env, Reply};
use super::*;
use crate::mcp::audit::AuditEntry;
use crate::mcp::bridge::access::{AccessAsk, AskLevel};
use crate::mcp::bridge::pair::ask_app;
use crate::mcp::bridge::wire::{PairOutcome, PairReply};
use crate::mcp::bridge::{self, PairLookup};
use crate::mcp::core::AutoDuration;
use crate::mcp::pairing::asked::Why;
use crate::mcp::pairing::model::PairPrompt;

async fn pair_asking(env: &Env, id: &str, asks: &[(&str, AskLevel)]) -> PairReply {
    let mut req = request(id);
    req.access = asks.iter().map(|(s, level)| AccessAsk { server: s.to_string(), level: *level }).collect();
    ask_app(env.port, &req).await.unwrap()
}

fn last_prompt(env: &Env) -> PairPrompt {
    env.last.lock().unwrap().clone().unwrap()
}

fn pair_entry(env: &Env) -> AuditEntry {
    env.core.audit.list().into_iter().find(|e| e.tool == "emparejar").unwrap()
}

#[tokio::test]
async fn asked_access_is_only_the_starting_point() {
    let env = start(vec![("claude", Reply::Accept(vec![("s-read", Access::Read)]))]).await;
    let r = pair_asking(&env, "claude", &[("WEB-PROD", AskLevel::Full), ("s-read", AskLevel::Read), ("otro", AskLevel::Full)]).await;
    assert_eq!(r.outcome, PairOutcome::Accepted, "{}", r.message);
    // El diálogo lo recibe resuelto…
    let asked = last_prompt(&env).requested.unwrap();
    assert_eq!(asked.access, BTreeMap::from([("s-full".to_string(), Access::Full), ("s-read".to_string(), Access::Read)]));
    assert_eq!((asked.unmatched[0].name.as_str(), asked.unmatched[0].why), ("otro", Why::Missing));
    // …pero se guarda (y se contesta) solo lo que mandó el usuario al aceptar.
    let saved = env.gate.pairing.registry().get("claude").unwrap().access;
    assert_eq!(saved, BTreeMap::from([("s-read".to_string(), Access::Read)]));
    assert_eq!(r.servers.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), vec!["db-server"]);
    // El registro: lo pedido junto a lo concedido.
    let e = pair_entry(&env);
    assert_eq!(
        e.message.as_deref(),
        Some("Permisos: db-server: Solo lectura. Pidió: WEB-PROD: Completo, s-read: Solo lectura, otro: Completo (no está en SSHorus).")
    );
    env.ct.cancel();
}

#[tokio::test]
async fn without_asking_nothing_changes() {
    let env = start(vec![("claude", Reply::Accept(vec![]))]).await;
    // Un puente viejo: sin `access` en el JSON.
    let body = r#"{"clientId":"claude","name":"Claude Code","program":"claude","pid":1,"cwd":null,"version":"1.0.0-beta.7"}"#;
    let url = format!("http://127.0.0.1:{}/pair", env.port);
    let r = reqwest::Client::new().post(&url).body(body).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 200);
    assert_eq!(last_prompt(&env).requested, None);
    assert_eq!(pair_entry(&env).message.as_deref(), Some("Permisos: sin acceso a ningún servidor."));
    env.ct.cancel();
}

#[tokio::test]
async fn replies_before_accepting_do_not_reveal_which_servers_exist() {
    let env = start(vec![("a", Reply::Reject), ("b", Reply::Reject)]).await;
    let real = pair_asking(&env, "a", &[("web-prod", AskLevel::Full)]).await;
    let made_up = pair_asking(&env, "b", &[("inventado", AskLevel::Full)]).await;
    assert_eq!(real, made_up);
    assert_eq!(real.outcome, PairOutcome::Rejected);
    // Lo que no se puede pedir se rechaza sin diálogo, y tampoco depende de los servidores.
    let shown = env.shown.load(Ordering::SeqCst);
    let dup = |s: &'static str| [(s, AskLevel::Read), (s, AskLevel::Full)];
    assert_eq!(pair_asking(&env, "c", &dup("web-prod")).await.outcome, PairOutcome::Invalid);
    let many: Vec<String> = (0..40).map(|i| format!("s{i}")).collect();
    let many: Vec<(&str, AskLevel)> = many.iter().map(|s| (s.as_str(), AskLevel::Read)).collect();
    assert_eq!(pair_asking(&env, "c", &many).await.outcome, PairOutcome::Invalid);
    let long = "x".repeat(101);
    assert_eq!(pair_asking(&env, "c", &[(&long, AskLevel::Read)]).await.outcome, PairOutcome::Invalid);
    let url = format!("http://127.0.0.1:{}/pair", env.port);
    let custom = r#"{"clientId":"c","name":"c","program":"c","pid":1,"cwd":null,"version":"1","access":[{"server":"web-prod","level":"custom"}]}"#;
    assert_eq!(reqwest::Client::new().post(&url).body(custom).send().await.unwrap().status().as_u16(), 400);
    assert_eq!(env.shown.load(Ordering::SeqCst), shown);
    // El tope se puede mandar entero (cabe en la petición).
    let max: Vec<String> = (0..32).map(|i| format!("{i:02}{}", "ñ".repeat(98))).collect();
    let max: Vec<(&str, AskLevel)> = max.iter().map(|s| (s.as_str(), AskLevel::Read)).collect();
    assert_eq!(pair_asking(&env, "a", &max).await.outcome, PairOutcome::Rejected);
    assert!(pair_entry(&env).message.unwrap().starts_with("Rechazado. Pidió: 00ñ"));
    env.ct.cancel();
}

#[tokio::test]
async fn asking_never_touches_auto_accept() {
    let env = start(vec![("claude", Reply::Accept(vec![("s-full", Access::Full), ("s-none", Access::Full)]))]).await;
    env.core.set_auto_at("s-full", policy::AutoLevel::Changes, AutoDuration::Session, 1).unwrap();
    // Guardado de antes en un servidor donde hoy nadie puede usarlo: la lista normal no lo enseña.
    env.core.config.update(|c| {
        c.auto_accept.insert("s-none".into(), policy::AutoLevel::All);
    })
    .unwrap();
    let levels = || env.core.auto_all_at(2).into_iter().map(|a| (a.server_id, a.level)).collect::<Vec<_>>();
    let before = (levels(), env.core.config.get());
    assert_eq!(env.core.auto_list_at(2).len(), 1);
    let r = pair_asking(&env, "claude", &[("*", AskLevel::Full)]).await;
    assert_eq!(r.outcome, PairOutcome::Accepted);
    assert_eq!((levels(), env.core.config.get()), before, "pedir (y aceptar) no lo cambia");
    // El diálogo sabe dónde está activo o guardado, para avisar en esos servidores.
    let auto: Vec<_> = last_prompt(&env).auto.into_iter().map(|a| (a.server_id, a.level)).collect();
    assert_eq!(auto, vec![("s-full".to_string(), policy::AutoLevel::Changes), ("s-none".to_string(), policy::AutoLevel::All)]);
    env.ct.cancel();

    // Sin nada activo, pedir Completo en todo no activa nada.
    let env = start(vec![("claude", Reply::Accept(vec![("s-full", Access::Full)]))]).await;
    let cfg = env.core.config.get();
    pair_asking(&env, "claude", &[("*", AskLevel::Full)]).await;
    assert!(env.core.auto_all_at(1).is_empty() && env.core.config.get() == cfg);
    env.ct.cancel();
}

/// «Aceptar automáticamente» guardado en un servidor al que ya nadie llega no vuelve solo cuando alguien recibe
/// Completo ahí por «Cambiar permisos» o por el token general.
#[tokio::test]
async fn pairing_without_a_server_turns_its_auto_accept_off() {
    let env = start(vec![("claude", Reply::Accept(vec![("s-full", Access::Full)]))]).await;
    let core = &env.core;
    let pairing = &env.gate.pairing;
    let full = |id: &str| BTreeMap::from([(id.to_string(), Access::Full)]);
    let give = |id: &str| core.change_access(5, || pairing.set_access("claude", full(id), &core.audit, &BTreeMap::new())).unwrap();

    assert_eq!(pair_asking(&env, "claude", &[]).await.outcome, PairOutcome::Accepted);
    give("s-none");
    core.set_auto_at("s-none", policy::AutoLevel::All, AutoDuration::Always, 1).unwrap();
    core.set_auto_at("s-full", policy::AutoLevel::Changes, AutoDuration::Always, 1).unwrap();
    // Vuelve a emparejarse sin s-none: ahí se apaga; donde el token general tiene Completo, sigue.
    assert_eq!(pair_asking(&env, "claude", &[]).await.outcome, PairOutcome::Accepted);
    assert_eq!(core.config.get().auto_accept.keys().map(String::as_str).collect::<Vec<_>>(), vec!["s-full"]);
    give("s-none");
    assert_eq!(core.auto_level_for("s-none", Access::Full, 6), policy::AutoLevel::Off, "sigue preguntando");

    // Guardado de antes (p. ej. de otra versión) donde hoy nadie puede usarlo: conceder no lo reactiva.
    let dormant = || {
        core.change_access(5, || pairing.set_access("claude", BTreeMap::new(), &core.audit, &BTreeMap::new())).unwrap();
        core.config.update(|c| {
            c.auto_accept.insert("s-none".into(), policy::AutoLevel::All);
        })
        .unwrap();
    };
    dormant();
    give("s-none");
    assert_eq!(core.auto_level_for("s-none", Access::Full, 6), policy::AutoLevel::Off, "Cambiar permisos");
    dormant();
    core.change_access(5, || {
        core.config.update(|c| {
            c.access.insert("s-none".into(), Access::Full);
        })
    })
    .unwrap();
    assert_eq!(core.auto_level_at("s-none", 6), policy::AutoLevel::Off, "token general");
    env.ct.cancel();
}

#[tokio::test]
async fn rejected_pairing_leaves_auto_accept_alone() {
    let env = start(vec![("claude", Reply::Reject)]).await;
    env.core.config.update(|c| {
        c.auto_accept.insert("s-none".into(), policy::AutoLevel::All);
    })
    .unwrap();
    let before = env.core.config.get();
    assert_eq!(pair_asking(&env, "claude", &[("*", AskLevel::Full)]).await.outcome, PairOutcome::Rejected);
    assert_eq!(env.core.config.get(), before);
    let all = env.core.auto_all_at(2);
    assert_eq!((all.len(), all[0].usable), (1, false), "la interfaz sabe que hoy nadie puede usarlo");
    env.ct.cancel();
}

#[tokio::test]
async fn bridge_tool_offers_to_ask_for_access() {
    let env = start(vec![]).await;
    let (mut w, mut r) = spawn_bridge_with(bridge::BridgeConfig {
        port: env.port,
        token: None,
        version: "0.0.0".into(),
        poll: Duration::from_millis(50),
        pairing: Some(PairLookup { client_id: "prueba-sin-emparejar".into(), service: "sshorus-test".into() }),
    });
    send(&mut w, r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#).await;
    let v = recv(&mut r).await;
    let tool = &v["result"]["tools"][0];
    assert_eq!(tool["inputSchema"]["properties"]["access"]["type"], "array");
    assert!(tool["inputSchema"].get("required").is_none());
    assert!(tool["description"].as_str().unwrap().contains("solo lo necesario"));
    env.ct.cancel();
}
