//! Agrupar ráfagas de cambios: un editor que guarda escribe varias veces seguidas (temporal,
//! renombrar, fecha). Se espera a que la carpeta lleve un rato quieta y se sube una sola vez.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::snapshot::Changes;

/// Tiempo sin cambios antes de subir.
pub const QUIET_MS: u64 = 500;
/// Espera antes de repetir lo que falló en el servidor: la primera y la más larga (se va doblando).
const RETRY_MS: u64 = 2_000;
const MAX_RETRY_MS: u64 = 60_000;

/// Un archivo que falló en el servidor: no se vuelve a intentar hasta `until` (ms).
#[derive(Debug, Clone, Copy)]
struct Hold {
    until: u64,
    delay: u64,
}

#[derive(Debug, Default)]
pub struct Debouncer {
    changed: BTreeSet<String>,
    removed: BTreeSet<String>,
    /// Momento (ms) del último cambio visto.
    last: u64,
    held: HashMap<String, Hold>,
}

impl Debouncer {
    pub fn push(&mut self, c: Changes, now_ms: u64) {
        if c.is_empty() {
            return;
        }
        for rel in c.changed {
            self.held.remove(&rel);
            self.removed.remove(&rel);
            self.changed.insert(rel);
        }
        for rel in c.removed {
            self.held.remove(&rel);
            self.changed.remove(&rel);
            self.removed.insert(rel);
        }
        self.last = now_ms;
    }

    /// Devuelve a la espera lo que se sacó y no se llegó a hacer (sin pisar un cambio más nuevo).
    pub fn put_back(&mut self, c: Changes) {
        for rel in c.changed {
            if !self.removed.contains(&rel) {
                self.changed.insert(rel);
            }
        }
        for rel in c.removed {
            if !self.changed.contains(&rel) {
                self.removed.insert(rel);
            }
        }
    }

    /// Como `put_back`, para lo que falló en el servidor: se repite más tarde (cada vez espera más).
    pub fn retry_later(&mut self, c: Changes, now_ms: u64) {
        for rel in c.changed.iter().chain(&c.removed) {
            let delay = self.held.get(rel).map_or(RETRY_MS, |h| (h.delay * 2).min(MAX_RETRY_MS));
            self.held.insert(rel.clone(), Hold { until: now_ms + delay, delay });
        }
        self.put_back(c);
    }

    /// Ya salió bien (o se descartó): la próxima vez no espera.
    pub fn settle(&mut self, rel: &str) {
        self.held.remove(rel);
    }

    fn waiting(&self, rel: &str, now_ms: u64) -> bool {
        self.held.get(rel).is_some_and(|h| now_ms < h.until)
    }

    pub fn has_pending(&self) -> bool {
        !self.changed.is_empty() || !self.removed.is_empty()
    }

    /// Cuántos están a la espera de repetirse tras un fallo del servidor.
    pub fn held(&self) -> usize {
        self.changed.iter().chain(&self.removed).filter(|r| self.held.contains_key(*r)).count()
    }

    /// Hay algo que hacer ya (no solo lo que espera para repetirse).
    pub fn has_due(&self, now_ms: u64) -> bool {
        self.changed.iter().chain(&self.removed).any(|r| !self.waiting(r, now_ms))
    }

    pub fn pending(&self) -> usize {
        self.changed.len() + self.removed.len()
    }

    /// Lo listo para subir si la carpeta lleva `QUIET_MS` quieta. Lo que aún se está subiendo
    /// (`busy`) se queda esperando: no se escriben dos copias a la vez sobre el mismo archivo.
    pub fn take_ready(&mut self, now_ms: u64, busy: &HashSet<String>) -> Option<Changes> {
        if !self.has_pending() || now_ms.saturating_sub(self.last) < QUIET_MS {
            return None;
        }
        let free = |r: &&String| !busy.contains(*r) && !self.waiting(r, now_ms);
        let changed: Vec<String> = self.changed.iter().filter(free).cloned().collect();
        let removed: Vec<String> = self.removed.iter().filter(free).cloned().collect();
        for r in changed.iter().chain(&removed) {
            self.changed.remove(r);
            self.removed.remove(r);
        }
        let out = Changes { changed, removed };
        (!out.is_empty()).then_some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ch(changed: &[&str], removed: &[&str]) -> Changes {
        Changes {
            changed: changed.iter().map(|s| s.to_string()).collect(),
            removed: removed.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn waits_for_quiet_then_flushes_once() {
        let mut d = Debouncer::default();
        let none = HashSet::new();
        d.push(ch(&["a"], &[]), 1000);
        assert!(d.take_ready(1200, &none).is_none());
        d.push(ch(&["a", "b"], &[]), 1300);
        assert!(d.take_ready(1700, &none).is_none());
        let out = d.take_ready(1800, &none).unwrap();
        assert_eq!(out.changed, vec!["a", "b"]);
        assert!(!d.has_pending());
        assert!(d.take_ready(5000, &none).is_none());
    }

    #[test]
    fn delete_then_recreate_is_a_change() {
        let mut d = Debouncer::default();
        d.push(ch(&[], &["a"]), 0);
        d.push(ch(&["a"], &[]), 100);
        let out = d.take_ready(1000, &HashSet::new()).unwrap();
        assert_eq!(out, ch(&["a"], &[]));

        d.push(ch(&["b"], &[]), 2000);
        d.push(ch(&[], &["b"]), 2100);
        assert_eq!(d.take_ready(3000, &HashSet::new()).unwrap(), ch(&[], &["b"]));
    }

    #[test]
    fn busy_files_wait_for_their_upload() {
        let mut d = Debouncer::default();
        d.push(ch(&["a", "b"], &[]), 0);
        let busy: HashSet<String> = ["a".to_string()].into();
        assert_eq!(d.take_ready(1000, &busy).unwrap(), ch(&["b"], &[]));
        assert_eq!(d.pending(), 1);
        assert!(d.take_ready(1100, &busy).is_none());
        assert_eq!(d.take_ready(1200, &HashSet::new()).unwrap(), ch(&["a"], &[]));
    }

    #[test]
    fn empty_push_does_not_reset_timer() {
        let mut d = Debouncer::default();
        d.push(ch(&["a"], &[]), 0);
        d.push(Changes::default(), 400);
        assert!(d.take_ready(600, &HashSet::new()).is_some());
    }

    #[test]
    fn failures_are_kept_and_retried_later_without_blocking_the_rest() {
        let mut d = Debouncer::default();
        let none = HashSet::new();
        d.push(ch(&["a", "b"], &["z"]), 0);
        assert_eq!(d.take_ready(1000, &none).unwrap(), ch(&["a", "b"], &["z"]));
        d.retry_later(ch(&["a"], &["z"]), 1000);
        d.put_back(ch(&["b"], &[]));
        assert_eq!((d.pending(), d.held(), d.has_due(1000)), (3, 2, true));
        assert_eq!(d.take_ready(1100, &none).unwrap(), ch(&["b"], &[]), "lo que no falló no espera");
        assert!(!d.has_due(1100), "lo demás espera");
        assert!(d.take_ready(2900, &none).is_none());
        assert_eq!(d.take_ready(3000, &none).unwrap(), ch(&["a"], &["z"]));
        d.retry_later(ch(&["a"], &[]), 3000);
        assert!(d.take_ready(6900, &none).is_none(), "cada vez espera más");
        assert_eq!(d.take_ready(7000, &none).unwrap(), ch(&["a"], &[]));
        for t in 1..20 {
            d.retry_later(ch(&["a"], &[]), t);
        }
        assert!(d.has_due(20 + MAX_RETRY_MS), "con un tope");

        // Guardarlo otra vez lo intenta ya, y un cambio más nuevo no se pisa con lo que falló.
        d.push(ch(&["a"], &[]), 100);
        assert_eq!(d.take_ready(700, &none).unwrap(), ch(&["a"], &[]));
        d.push(ch(&[], &["a"]), 800);
        d.put_back(ch(&["a"], &[]));
        assert_eq!(d.take_ready(1500, &none).unwrap(), ch(&[], &["a"]));
    }

    #[test]
    fn settled_files_do_not_wait_again() {
        let mut d = Debouncer::default();
        d.retry_later(ch(&["a"], &[]), 0);
        d.settle("a");
        assert_eq!(d.held(), 0);
        assert!(d.take_ready(QUIET_MS, &HashSet::new()).is_some());
    }
}
