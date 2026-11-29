// "Random" option for every interval the person sets (AFK mode, Auto Rejoin,
// delay between accounts, recording delays...). docs/features/random-timing.md.
//
// Format kept on purpose: the setting that already existed (`Afk.IntervalMinutes`,
// `General.AccountJoinDelay`...) is the **minimum**, so an old INI keeps working
// as a fixed time. Two sibling keys turn it into a range:
//   `<Name>Random=true`   the range is on;
//   `<Name>Max...`        the top of the range, in the same unit as the minimum.
// Off, missing, empty or not above the minimum = the fixed time of before.

/// A closed range of whole units (seconds, minutes...). `min <= max` always.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
    pub min: u64,
    pub max: u64,
}

impl Span {
    /// `max` of `None`, or not above `min`, is a fixed time (a range of one value).
    pub fn new(min: u64, max: Option<u64>) -> Self {
        Self {
            min,
            max: max.filter(|m| *m > min).unwrap_or(min),
        }
    }

    pub fn is_random(&self) -> bool {
        self.max > self.min
    }

    /// A value inside the range from a source of entropy (tests pass their own).
    pub fn pick_with(&self, entropy: u64) -> u64 {
        let width = self.max - self.min + 1;
        self.min + entropy % width
    }

    /// A value inside the range, from the OS random source.
    pub fn pick(&self) -> u64 {
        if !self.is_random() {
            return self.min;
        }
        self.pick_with(os_entropy())
    }

    /// The part above the minimum, picked: what a scheduler adds on top of a
    /// base wait it already keeps (`0` for a fixed time).
    pub fn pick_extra(&self) -> u64 {
        self.pick() - self.min
    }
}

/// 64 bits do gerador do sistema (também o sorteio de servidor, `server_draw_entropy`).
pub fn os_entropy() -> u64 {
    let mut bytes = [0u8; 8];
    // A failed OS source falls back to the clock: random timing is a nicety,
    // never a reason to stop a launch or a cycle.
    if getrandom::fill(&mut bytes).is_err() {
        return crate::unix_nanos() as u64;
    }
    u64::from_le_bytes(bytes)
}

/// The top of the range from the two sibling settings: `Some(max)` only when the
/// switch is on and the value is a positive number.
pub fn max_from_settings(random_on: bool, max_raw: &str) -> Option<u64> {
    if !random_on {
        return None;
    }
    max_raw.trim().parse::<i64>().ok().filter(|v| *v > 0).map(|v| v as u64)
}

#[cfg(test)]
mod random_timing_tests {
    use super::*;

    #[test]
    fn without_a_max_the_time_is_fixed() {
        let span = Span::new(10, None);
        assert!(!span.is_random());
        assert_eq!(span.pick(), 10);
        assert_eq!(span.pick_with(12345), 10);
        assert_eq!(span.pick_extra(), 0);
    }

    #[test]
    fn a_max_not_above_the_min_is_fixed_too() {
        assert_eq!(Span::new(10, Some(10)), Span { min: 10, max: 10 });
        assert_eq!(Span::new(10, Some(3)), Span { min: 10, max: 10 });
        assert_eq!(Span::new(10, Some(0)), Span { min: 10, max: 10 });
    }

    #[test]
    fn the_picked_value_covers_the_whole_range_and_never_leaves_it() {
        let span = Span::new(5, Some(8));
        let mut seen = std::collections::BTreeSet::new();
        for entropy in 0..64u64 {
            let v = span.pick_with(entropy);
            assert!((5..=8).contains(&v), "{v} outside 5..=8");
            seen.insert(v);
        }
        assert_eq!(seen.into_iter().collect::<Vec<_>>(), vec![5, 6, 7, 8]);
    }

    #[test]
    fn the_os_source_stays_inside_the_range_and_varies() {
        let span = Span::new(10, Some(1000));
        let values: Vec<u64> = (0..200).map(|_| span.pick()).collect();
        assert!(values.iter().all(|v| (10..=1000).contains(v)));
        assert!(values.iter().any(|v| *v != values[0]), "200 picks all equal");
    }

    #[test]
    fn the_extra_is_the_part_above_the_minimum() {
        let span = Span::new(60, Some(90));
        for _ in 0..100 {
            assert!(span.pick_extra() <= 30);
        }
    }

    #[test]
    fn the_max_only_counts_when_the_switch_is_on_and_the_value_is_positive() {
        assert_eq!(max_from_settings(true, "30"), Some(30));
        assert_eq!(max_from_settings(true, " 30 "), Some(30));
        assert_eq!(max_from_settings(false, "30"), None);
        assert_eq!(max_from_settings(true, ""), None);
        assert_eq!(max_from_settings(true, "0"), None);
        assert_eq!(max_from_settings(true, "-4"), None);
        assert_eq!(max_from_settings(true, "abc"), None);
    }

    #[test]
    fn an_old_ini_without_the_new_keys_stays_fixed() {
        // The old file has the minimum only: no switch, no max.
        let span = Span::new(19, max_from_settings(false, ""));
        assert!(!span.is_random());
        assert_eq!(span.pick(), 19);
    }
}
