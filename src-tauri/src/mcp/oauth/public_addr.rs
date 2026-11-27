//! El documento de un cliente solo se descarga de una dirección pública de Internet. Quien pide el
//! permiso elige el `client_id`: sin esto podría hacer que SSHorus llamara a la red de casa o a este mismo
//! equipo (un router, un panel sin contraseña). Se resuelve el nombre una vez, se comprueban todas sus
//! direcciones y la descarga va a esa misma dirección (así no se cuela otra con un DNS que cambia).

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use reqwest::Url;

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_multicast()
        || a == 0
        || a >= 240
        // 100.64.0.0/10 (CGNAT) y 198.18.0.0/15 (pruebas de red).
        || (a == 100 && (64..128).contains(&b))
        || (a == 198 && (b == 18 || b == 19)))
}

fn public_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return public_v4(v4);
    }
    let first = ip.segments()[0];
    !(ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        // fc00::/7 (red local), fe80::/10 (enlace) y 2001:db8::/32 (documentación).
        || (first & 0xfe00) == 0xfc00
        || (first & 0xffc0) == 0xfe80
        || (first == 0x2001 && ip.segments()[1] == 0x0db8))
}

/// ¿Es una dirección pública de Internet?
pub fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => public_v4(v),
        IpAddr::V6(v) => public_v6(v),
    }
}

/// Nombre y dirección pública a la que descargar `url`. Error si alguna de sus direcciones no es pública.
pub async fn resolve_public(url: &Url) -> Result<(String, SocketAddr), String> {
    let host = url.host_str().ok_or("el documento del cliente no tiene nombre de sitio")?.to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(|e| format!("no se encontró {host}: {e}"))?
        .collect();
    match addrs.first() {
        None => Err(format!("no se encontró {host}")),
        Some(_) if addrs.iter().any(|a| !public_ip(a.ip())) => {
            Err(format!("{host} apunta a una red privada o a este equipo: no se descarga"))
        }
        Some(a) => Ok((host, *a)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_addresses() {
        for ok in ["1.1.1.1", "160.79.104.10", "2606:4700::1111", "::ffff:8.8.8.8"] {
            assert!(public_ip(ok.parse().unwrap()), "{ok}");
        }
        for bad in [
            "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
            "255.255.255.255", "198.18.0.1", "::1", "fd00::1", "fe80::1", "::ffff:192.168.1.1", "2001:db8::1",
        ] {
            assert!(!public_ip(bad.parse().unwrap()), "{bad}");
        }
    }
}
