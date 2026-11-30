//! «Probar conexión» con un servidor SSH de mentira en este proceso: acepta la llave como primer factor y
//! pide además contraseña. Cuenta las conexiones.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use russh::keys::ssh_key::{private::Ed25519Keypair, LineEnding};
use russh::keys::PrivateKey;
use russh::server::{self, Auth, VerifiedPublicKey};
use russh::{MethodKind, MethodSet};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::ssh::connect::testutil::test_profile;
use crate::types::AuthMethod;


struct TwoFactors;
impl server::Handler for TwoFactors {
    type Error = russh::Error;
    async fn auth_publickey(&mut self, _user: &str, _key: VerifiedPublicKey<'_>) -> Result<Auth, Self::Error> {
        Ok(Auth::Reject {
            proceed_with_methods: Some(MethodSet::from(&[MethodKind::Password][..])),
            partial_success: true,
        })
    }
}

/// Un servidor con 2FA en un intermedio no admite repetir: la prueba pasa una sola vez.
#[tokio::test]
async fn si_pide_contrasena_al_autenticar_no_se_vuelve_a_conectar() {
    let key = PrivateKey::from(Ed25519Keypair::from_seed(&[7; 32]));
    let pem = key.to_openssh(LineEnding::LF).unwrap();
    let key_path = std::env::temp_dir().join(format!("sshorus-probe-{}", uuid::Uuid::new_v4()));
    std::fs::write(&key_path, pem.as_bytes()).unwrap();
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..Default::default()
    });
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let count = Arc::new(AtomicUsize::new(0));
    let seen = count.clone();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            seen.fetch_add(1, Ordering::SeqCst);
            let config = config.clone();
            tokio::spawn(async move {
                if let Ok(s) = server::run_stream(config, tcp, TwoFactors).await {
                    let _ = s.await;
                }
            });
        }
    });

    let profile = ServerProfile {
        port,
        auth: AuthMethod::Key,
        key_path: Some(key_path.display().to_string()),
        ..test_profile()
    };
    let cancel = CancellationToken::new();
    let r = test_connection(&[], &profile, Credentials::default(), HostKeyPolicy::AcceptAny, TEST_TIMEOUT, &cancel).await;
    let _ = std::fs::remove_file(&key_path);
    assert_eq!(r.expect("prueba").skipped, Some(AuthSkipped::Password));
    assert_eq!(count.load(Ordering::SeqCst), 1, "una sola conexión");
}

