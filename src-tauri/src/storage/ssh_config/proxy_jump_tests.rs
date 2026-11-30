//! `ProxyJump` al importar y al exportar.

use std::fs;

use super::export::export;
use super::import::{import, import_preview, SshImportCandidate};
use super::proxy_jump::ImportJump;
use super::tests::{srv, Tmp};
use crate::types::ServerProfile;

fn preview(config: &str, saved: &[ServerProfile]) -> Vec<SshImportCandidate> {
    let t = Tmp::new();
    t.write(".ssh/config", config);
    import_preview(&t.env(), saved).unwrap()
}

fn find<'a>(list: &'a [SshImportCandidate], name: &str) -> &'a SshImportCandidate {
    list.iter().find(|c| c.server.name == name).unwrap_or_else(|| panic!("falta {name}"))
}

/// Nombre del intermedio de un candidato («?motivo» si no se pudo resolver).
fn jump_name(list: &[SshImportCandidate], name: &str) -> String {
    match &find(list, name).jump {
        None => "directo".into(),
        Some(ImportJump::Saved { name, .. }) => format!("guardado {name}"),
        Some(ImportJump::Candidate { index, name }) => {
            assert_eq!(list[*index].server.name, *name);
            format!("nuevo {name}")
        }
        Some(ImportJump::Unresolved { reason, .. }) => format!("?{reason}"),
    }
}

const SIMPLE: &str = "Host bastion\n  HostName 1.2.3.4\n  User ops\n\nHost db\n  HostName 10.0.0.5\n  User root\n  ProxyJump bastion\n\nHost app\n  HostName 10.0.0.6\n  ProxyJump ops@1.2.3.4:22\n\nHost no\n  HostName 9.9.9.9\n  ProxyJump none\n\nHost *\n  ProxyJump otro\n";

#[test]
fn salto_simple_por_alias_o_por_direccion() {
    let l = preview(&SIMPLE.replace("\n\nHost *\n  ProxyJump otro\n", "\n"), &[]);
    assert_eq!(jump_name(&l, "bastion"), "directo");
    assert_eq!(jump_name(&l, "db"), "nuevo bastion");
    assert_eq!(jump_name(&l, "app"), "nuevo bastion");
    assert_eq!(jump_name(&l, "no"), "directo", "none gana");
    assert!(l.iter().all(|c| c.server.jump_id.is_none()), "el id se pone al guardar el salto");
}

#[test]
fn salto_ya_guardado() {
    let b = srv("Mi bastión", "1.2.3.4", 22, "ops", None);
    let l = preview("Host db\n  HostName 10.0.0.5\n  User root\n  ProxyJump ops@1.2.3.4\n", std::slice::from_ref(&b));
    assert_eq!(jump_name(&l, "db"), "guardado Mi bastión");
    assert_eq!(l[0].server.jump_id.as_deref(), Some(b.id.as_str()));
    // También por el alias con el que SSHorus lo exporta, y si el propio Host ya estaba guardado.
    let l = preview("Host db\n  ProxyJump mi-bastion\n", std::slice::from_ref(&b));
    assert_eq!(jump_name(&l, "db"), "guardado Mi bastión");
    let l = preview(&SIMPLE.replace("Host *", "Host otro"), std::slice::from_ref(&b));
    assert_eq!(jump_name(&l, "db"), "guardado Mi bastión");
}

#[test]
fn sin_resolver_se_avisa() {
    let l = preview(SIMPLE, &[]);
    assert!(jump_name(&l, "bastion").contains("«otro» no está guardado"), "el Host * también vale");
    assert!(jump_name(&l, "db").starts_with('?'), "su salto tampoco se puede usar");
    let l = preview("Host a\n  ProxyJump %r@x\nHost b\n  ProxyJump b\n", &[]);
    assert!(jump_name(&l, "a").contains("comodines"));
    assert!(jump_name(&l, "b").contains("círculo"));
    let l = preview("Host a\n  ProxyJump b\nHost b\n  ProxyJump a\n", &[]);
    assert!(jump_name(&l, "a").contains("círculo") || jump_name(&l, "b").contains("círculo"));
    assert!(jump_name(&l, "a").starts_with('?') && jump_name(&l, "b").starts_with('?'));
}

#[test]
fn proxy_command_queda_fuera() {
    let l = preview("Host b\nHost a\n  ProxyCommand nc %h %p\n  ProxyJump b\n", &[]);
    assert_eq!(jump_name(&l, "a"), "directo", "gana el primero y SSHorus no lo lee");
    let l = preview("Host b\nHost a\n  ProxyJump b\n  ProxyCommand nc %h %p\n", &[]);
    assert_eq!(jump_name(&l, "a"), "nuevo b");
}

#[test]
fn listas() {
    // «b» ya pasa por «a» en el archivo: vale tal cual.
    let l = preview("Host a\n  User u\nHost b\n  ProxyJump a\nHost c\n  ProxyJump a,b\n", &[]);
    assert_eq!((jump_name(&l, "c"), l.len()), ("nuevo b".into(), 3));
    // Si no, se propone un «b» que pase por «a» (y lo comparten los que hagan lo mismo).
    let l = preview("Host a\nHost b\n  User ops\nHost c\n  ProxyJump a,b\nHost d\n  ProxyJump a,b\n", &[]);
    assert_eq!(jump_name(&l, "b"), "directo");
    assert_eq!(jump_name(&l, "c"), "nuevo b (vía a)");
    assert_eq!(jump_name(&l, "d"), "nuevo b (vía a)");
    assert_eq!(jump_name(&l, "b (vía a)"), "nuevo a");
    assert_eq!(find(&l, "b (vía a)").server.username, "ops");
    assert_eq!(l.len(), 5);
    // Con uno guardado que ya pasa por el otro.
    let a = srv("A", "a", 22, "yo", None);
    let mut b = srv("B", "b", 22, "yo", None);
    b.jump_id = Some(a.id.clone());
    let l = preview("Host c\n  ProxyJump a,b\n", &[a, b]);
    assert_eq!(jump_name(&l, "c"), "guardado B");
}

#[test]
fn el_mismo_destino_por_otro_salto_es_otro_servidor() {
    let a = srv("A", "a", 22, "yo", None);
    let b = srv("B", "b", 22, "yo", None);
    let mut x = srv("X por A", "10.0.0.5", 22, "yo", None);
    x.jump_id = Some(a.id.clone());
    let saved = [a, b, x.clone()];
    let cfg = "Host x1\n  HostName 10.0.0.5\n  ProxyJump a\nHost x2\n  HostName 10.0.0.5\n  ProxyJump b\n";
    let l = preview(cfg, &saved);
    assert_eq!(find(&l, "x1").existing_id.as_deref(), Some(x.id.as_str()));
    assert_eq!(find(&l, "x2").existing_id, None);
}

#[test]
fn importar_sin_vista_previa_nunca_deja_uno_directo() {
    let t = Tmp::new();
    t.write(".ssh/config", SIMPLE);
    let l = import(&t.env(), &[]).unwrap();
    assert_eq!(l.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["no"]);
}

#[test]
fn exportar_escribe_proxy_jump_o_no_exporta() {
    let t = Tmp::new();
    let env = t.env();
    let a = srv("Bastión", "1.2.3.4", 22, "ops", None);
    let mut b = srv("db", "10.0.0.5", 22, "root", None);
    b.jump_id = Some(a.id.clone());
    let mut roto = srv("roto", "10.0.0.6", 22, "root", None);
    roto.jump_id = Some("borrado".into());
    export(&env, &[a, b, roto]).unwrap();
    let text = fs::read_to_string(&env.config).unwrap();
    assert!(text.contains("Host db\n    HostName 10.0.0.5\n    User root\n    ProxyJump bastion\n"), "{text}");
    assert!(!text.contains("Host roto") && !text.contains("10.0.0.6"), "no puede quedar como acceso directo: {text}");
    assert!(text.contains("# roto: no se exporta"));
}

/// A y B directos, y un «mid» (10.0.0.5) que pasa por A.
fn two_networks() -> Vec<ServerProfile> {
    let a = srv("A", "a", 22, "yo", None);
    let b = srv("B", "b", 22, "yo", None);
    let mut mid = srv("Mid por A", "10.0.0.5", 22, "u", None);
    mid.jump_id = Some(a.id.clone());
    vec![a, b, mid]
}

const MID: &str = "Host mid\n  HostName 10.0.0.5\n  User u\n";
const INNER: &str = "Host inner\n  HostName 10.9.9.9\n  User root\n  ProxyJump mid\n";

/// El «mid» del archivo va por B: el guardado por A es otra máquina y no puede ser el salto de nadie.
#[test]
fn un_guardado_por_otro_camino_no_sirve_de_salto() {
    let saved = two_networks();
    for cfg in [format!("{MID}  ProxyJump b\n{INNER}"), format!("{INNER}{MID}  ProxyJump b\n")] {
        let l = preview(&cfg, &saved);
        assert_eq!(find(&l, "mid").existing_id, None);
        assert_eq!(jump_name(&l, "mid"), "guardado B");
        assert_eq!(jump_name(&l, "inner"), "nuevo mid", "por el mid del archivo");
        assert_eq!(find(&l, "inner").server.jump_id, None);
    }
}

#[test]
fn un_guardado_con_intermedio_no_es_el_directo_del_archivo() {
    let saved = two_networks();
    for cfg in [format!("{MID}{INNER}"), format!("{INNER}{MID}")] {
        let l = preview(&cfg, &saved);
        assert_eq!((find(&l, "mid").existing_id.as_deref(), jump_name(&l, "mid").as_str()), (None, "directo"));
        assert_eq!(jump_name(&l, "inner"), "nuevo mid");
    }
    // Sin `Host mid`: «u@10.0.0.5» es el directo, que no está. No se usa el que va por A.
    let l = preview("Host inner\n  ProxyJump u@10.0.0.5\n", &saved);
    assert!(jump_name(&l, "inner").contains("por otro camino"), "{}", jump_name(&l, "inner"));
}

/// Y al revés: si en SSHorus es directo y en el archivo pasa por B, tampoco es el mismo salto.
#[test]
fn un_guardado_directo_no_es_el_que_pasa_por_otro() {
    let direct = srv("Mid directo", "10.0.0.5", 22, "u", None);
    let b = srv("B", "b", 22, "yo", None);
    let l = preview(&format!("{MID}  ProxyJump b\n{INNER}"), &[direct, b]);
    assert_eq!(jump_name(&l, "inner"), "nuevo mid");
    assert_eq!(find(&l, "mid").existing_id, None);
}

/// Dos guardados iguales por caminos distintos: cada Host encuentra el suyo y reimportar no duplica.
#[test]
fn se_busca_el_guardado_tambien_por_su_camino() {
    let mut saved = two_networks();
    let mut mid_b = saved[2].clone();
    mid_b.id = "mid-b".into();
    mid_b.name = "Mid por B".into();
    mid_b.jump_id = Some(saved[1].id.clone());
    saved.push(mid_b);
    let cfg = "Host m1\n  HostName 10.0.0.5\n  User u\n  ProxyJump a\nHost m2\n  HostName 10.0.0.5\n  User u\n  ProxyJump b\n";
    let l = preview(cfg, &saved);
    assert_eq!(find(&l, "m1").existing_id.as_deref(), Some(saved[2].id.as_str()));
    assert_eq!(find(&l, "m2").existing_id.as_deref(), Some("mid-b"), "no se vuelve a ofrecer");
    // Y como salto, el de su camino.
    let l = preview(&format!("{cfg}Host x\n  ProxyJump m2\n"), &saved);
    assert_eq!(jump_name(&l, "x"), "guardado Mid por B");
}

/// «none» en ProxyJump significa «directo»: ningún alias puede llamarse así.
#[test]
fn ningun_alias_se_llama_none() {
    let t = Tmp::new();
    let env = t.env();
    let a = srv("None", "1.2.3.4", 22, "ops", None);
    let mut b = srv("db", "10.0.0.5", 22, "root", None);
    b.jump_id = Some(a.id.clone());
    let ids = std::collections::BTreeMap::from([(a.id.clone(), Some("NONE".to_string()))]);
    let known = std::collections::HashSet::from([a.id.clone()]);
    assert!(super::alias::update_overrides(&env, &ids, &known).is_err(), "tampoco a mano");
    // Uno escrito por una versión anterior en su archivo tampoco vale.
    t.write(".config/sshorus/ssh-aliases.json", &format!("{{\"{}\":\"none\"}}", a.id));
    export(&env, &[a, b]).unwrap();
    let text = fs::read_to_string(&env.config).unwrap();
    assert!(!text.contains("Host none\n") && !text.contains("ProxyJump none\n"), "{text}");
    assert!(text.contains("Host none-2\n") && text.contains("ProxyJump none-2\n"), "{text}");
}
