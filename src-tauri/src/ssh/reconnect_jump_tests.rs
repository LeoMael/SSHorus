//! Reconexión de una sesión con servidor intermedio: se rehace la cadena entera.

use super::*;
use crate::ssh::jump_live_tests::{dest, hop, leg, Relay};
use crate::ssh::connect::testutil::TEST_PASSWORD;

#[tokio::test]
#[ignore]
async fn si_cae_el_intermedio_se_rehace_la_cadena() {
    let relay = Relay::start().await;
    let env = TestEnv::new(true, 5);
    let bastion = leg(hop(relay.port), TEST_PASSWORD);
    let target = dest();
    let opened = connect::connect_chain(
        std::slice::from_ref(&bastion),
        &target,
        test_creds(),
        HostKeyPolicy::AcceptAny,
        Duration::from_secs(10),
    );
    let (session, shared) = opened.await.expect("conexión");
    let (id, session) = (session.info.id.clone(), Arc::new(session));
    env.store.insert(session.clone()).await;
    let sup = Supervised {
        dest: held(dest(), &test_creds(), false),
        hops: vec![held(bastion.profile, &bastion.creds, false)],
        policy: HostKeyPolicy::AcceptAny,
        session,
        shared,
    };
    let task = tokio::spawn(supervise(env.clone(), sup, fast_timing(300)));
    relay.cut();
    wait_until("la reconexión", 20, || !env.reconnected().is_empty()).await;
    let first = &env.reconnecting()[0];
    assert!(first.reason.contains("Se cayó el servidor intermedio «Bastión»"), "{}", first.reason);
    let info = &env.reconnected()[0];
    assert_eq!((info.id.as_str(), info.via.as_deref()), (id.as_str(), Some("Bastión")));
    assert_eq!(relay.alive.load(Ordering::SeqCst), 1, "una sola conexión con el intermedio");
    finish(&env, &id, task).await;
}

/// Con el secreto del intermedio en la bóveda, se lee el suyo en cada intento.
#[tokio::test]
async fn el_secreto_de_cada_salto_se_pide_por_separado() {
    let env = TestEnv::new(true, 1);
    *env.secret.lock().unwrap() = Some("guardada".into());
    let h = held(hop(1), &Credentials::default(), true);
    let c = creds_for_attempt(&*env, &h, "s1", 1, 1, &CancellationToken::new()).await.ok().expect("credenciales");
    assert_eq!(c.password.as_deref(), Some("guardada"));
}

#[test]
fn el_motivo_dice_en_que_salto_fallo() {
    use crate::error::HopError;
    use crate::types::HopRef;
    let at = |dest| {
        let hop = HopRef { profile_id: "b".into(), name: "Bastión".into(), host: "b".into(), port: 22, index: 0, dest, opened: true };
        AppError::AtHop(Box::new(HopError { hop, error: AppError::NeedsPassword }))
    };
    assert!(fatal_reason(&at(false)).unwrap().starts_with("en el servidor intermedio «Bastión»"));
    assert!(fatal_reason(&at(true)).unwrap().starts_with("en el destino «Bastión»"));
}
