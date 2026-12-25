//! How many requests are under way at once. A kernel has only so many sockets for all programs.
use std::cell::Cell;
use std::rc::Rc;

/// As many as Bun has.
const PLACES: u16 = 256;
/// Bun's name for another number.
const VARIABLE: &str = "BUN_CONFIG_MAX_HTTP_REQUESTS";

/// The places that are free.
#[derive(Clone)]
pub struct Places(Rc<Cell<usize>>);

/// What a request needs from its connection to the end of the answer. Dropping it lets the next one begin.
pub struct Place(Places);

impl Places {
    pub fn new(count: usize) -> Places {
        Places(Rc::new(Cell::new(count)))
    }

    /// As many as the environment says.
    pub fn wanted() -> Places {
        let given = std::env::var(VARIABLE).ok();
        let given = given.and_then(|text| text.parse().ok());
        Places::new(given.filter(|&count| count > 0).unwrap_or(PLACES).into())
    }

    pub fn are_taken(&self) -> bool {
        self.0.get() == 0
    }

    pub fn take(&self) -> Option<Place> {
        self.0.set(self.0.get().checked_sub(1)?);
        Some(Place(self.clone()))
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let Places(free) = &self.0;
        free.set(free.get() + 1);
    }
}
