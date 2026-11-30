//! Cadena de intermedios: orden, círculos, tope, borrados y claves de máquina.

use super::*;
use crate::ssh::connect::testutil::test_profile;

pub(super) fn srv(id: &str, jump: Option<&str>) -> ServerProfile {
    ServerProfile {
        id: id.into(),
        name: id.to_uppercase(),
        host: format!("{id}.lan"),
        port: 22,
        jump_id: jump.map(Into::into),
        ..test_profile()
    }
}

fn ids(hops: &[ServerProfile]) -> Vec<&str> {
    hops.iter().map(|h| h.id.as_str()).collect()
}

fn message<T: std::fmt::Debug>(r: AppResult<T>) -> String {
    match r {
        Err(AppError::Invalid(m)) => m,
        other => panic!("se esperaba Invalid: {other:?}"),
    }
}

#[test]
fn sin_intermedio_es_directo() {
    let all = vec![srv("a", None), srv("b", Some("  "))];
    assert!(resolve(&all[0], &all).unwrap().is_empty());
    assert!(resolve(&all[1], &all).unwrap().is_empty(), "vacío = directo");
}

#[test]
fn se_encadenan_del_primero_al_mas_cercano() {
    let all = vec![srv("destino", Some("b")), srv("a", None), srv("b", Some("a"))];
    let hops = resolve(&all[0], &all).unwrap();
    assert_eq!(ids(&hops), ["a", "b"]);
    let refs: Vec<&ServerProfile> = hops.iter().collect();
    assert_eq!(via_label(&refs).as_deref(), Some("A → B"));
    assert_eq!(via_saved(&all[0], &all).as_deref(), Some("A → B"));
    assert_eq!(route_key(&all[0], &refs), "destino.lan:22<b.lan:22<a.lan:22");
    check_chain(&all[0], &refs).unwrap();
}

#[test]
fn los_circulos_se_detectan() {
    let yo = vec![srv("a", Some("a"))];
    assert!(message(resolve(&yo[0], &yo)).contains("círculo (A → A)"));
    let all = vec![srv("a", Some("b")), srv("b", Some("c")), srv("c", Some("b"))];
    assert!(message(resolve(&all[0], &all)).contains("círculo (A → B → C → B)"));
    assert!(message(check_save(&all[2], &all)).contains("círculo"));
}

#[test]
fn el_tope_de_saltos_cuenta_tambien_para_los_que_pasan_por_el() {
    // s0 → s1 → … → s5: cinco intermedios, justo el tope.
    let mut all: Vec<ServerProfile> = (0..MAX_JUMPS)
        .map(|i| srv(&format!("s{i}"), Some(&format!("s{}", i + 1))))
        .collect();
    all.push(srv(&format!("s{MAX_JUMPS}"), None));
    assert_eq!(resolve(&all[0], &all).unwrap().len(), MAX_JUMPS);
    check_save(&all[0], &all).unwrap();
    // Al último se le pone otro por delante: ahora el primero se pasa.
    all.push(srv("extra", None));
    all[MAX_JUMPS].jump_id = Some("extra".into());
    assert!(message(resolve(&all[0], &all)).contains("más de 5"));
    let last = all[MAX_JUMPS].clone();
    assert!(message(check_save(&last, &all)).contains("más de 5"));
}

#[test]
fn intermedio_borrado() {
    let all = vec![srv("destino", Some("b")), srv("b", Some("fantasma"))];
    let m = message(resolve(&all[0], &all));
    assert!(m.contains("«B»") && m.contains("ya no existe"), "{m}");
    check_save(&all[0], &all).expect("guardar sí se puede: una copia puede traerlo después");
    assert!(via_saved(&all[0], &all).is_some(), "nunca parece directo");
}

#[test]
fn nunca_directo_si_el_perfil_tiene_intermedio() {
    let (dest, a, b) = (srv("destino", Some("b")), srv("a", None), srv("b", Some("a")));
    assert!(check_chain(&dest, &[]).is_err(), "sin saltos");
    assert!(check_chain(&dest, &[&b]).is_err(), "falta el de b");
    assert!(check_chain(&dest, &[&a]).is_err(), "otro intermedio");
    assert!(check_chain(&a, &[&b]).is_err(), "sobra uno");
    check_chain(&a, &[]).unwrap();
}

#[test]
fn rutas_que_pasan_por_una_maquina() {
    assert!(route_touches("a:22", "a:22"));
    assert!(route_touches("b:22<a:22", "a:22"), "lo que cuelga del bastión");
    assert!(route_touches("c:22<b:22<a:22", "b:22<a:22"));
    assert!(!route_touches("b:22<a:22", "b:22"), "b directo es otra máquina que b por a");
    assert!(!route_touches("xa:22", "a:22"));
    assert!(!route_touches("a:22", "b:22<a:22"));
}
