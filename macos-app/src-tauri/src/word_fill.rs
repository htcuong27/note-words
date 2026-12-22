use std::collections::{HashMap, HashSet};

use rand::seq::SliceRandom;

use crate::models::FillCheckResult;

#[allow(dead_code)]
pub const MIN_HIDDEN_HINT_CHARS: usize = 2;

pub fn is_fillable_char(ch: char) -> bool {
    ch.is_alphanumeric()
}

pub fn get_fillable_indices(word: &str) -> Vec<usize> {
    word.chars()
        .enumerate()
        .filter_map(|(idx, ch)| if is_fillable_char(ch) { Some(idx) } else { None })
        .collect()
}

/// Minimum number of fillable characters that must remain hidden when using hints.
/// - Words with >= 4 fillable chars: always leave at least 2 hidden.
/// - Words with 2-3 fillable chars: leave at least 1 hidden.
/// - Words with 0-1 fillable chars: 0.
#[allow(dead_code)]
pub fn get_min_hidden_chars(total_fillable: usize) -> usize {
    if total_fillable >= 4 {
        MIN_HIDDEN_HINT_CHARS
    } else if total_fillable >= 2 {
        1
    } else {
        0
    }
}

#[allow(dead_code)]
pub fn get_remaining_hidden_count(word: &str, revealed_indices: &HashSet<usize>) -> usize {
    get_fillable_indices(word)
        .into_iter()
        .filter(|idx| !revealed_indices.contains(idx))
        .count()
}

#[allow(dead_code)]
pub fn can_reveal_letter_hint(word: &str, revealed_indices: &HashSet<usize>) -> bool {
    let fillable = get_fillable_indices(word);
    let min_hidden = get_min_hidden_chars(fillable.len());
    get_remaining_hidden_count(word, revealed_indices) > min_hidden
}

/// Picks the next blank index to reveal as a hint while respecting the Leave-2-Hidden rule.
/// Prioritizes the leftmost unrevealed candidate index (first-letter anchor).
#[allow(dead_code)]
pub fn pick_next_hint_index(
    word: &str,
    candidate_blank_indices: &[usize],
    revealed_indices: &HashSet<usize>,
) -> Option<usize> {
    if !can_reveal_letter_hint(word, revealed_indices) {
        return None;
    }
    candidate_blank_indices
        .iter()
        .copied()
        .find(|idx| !revealed_indices.contains(idx))
}

pub fn get_blank_count(total_fillable: usize, wrong_attempts: usize) -> usize {
    if total_fillable == 0 {
        return 0;
    }
    let initial = if total_fillable <= 2 {
        1
    } else {
        let ceil_35 = ((total_fillable as f64) * 0.35).ceil() as usize;
        ceil_35.max(1).min(total_fillable - 1)
    };
    let step = (((total_fillable as f64) * 0.2).floor() as usize).max(1);
    (initial + wrong_attempts.saturating_mul(step)).min(total_fillable)
}

pub fn pick_random_blank_indices(
    word: &str,
    wrong_attempts: usize,
    prev_blanks: Option<&[usize]>,
) -> Vec<usize> {
    let fillable = get_fillable_indices(word);
    if fillable.is_empty() {
        return Vec::new();
    }

    let count = get_blank_count(fillable.len(), wrong_attempts);
    let max_tries = if prev_blanks.is_some() && count < fillable.len() && fillable.len() > 1 {
        3
    } else {
        1
    };

    let mut rng = rand::thread_rng();
    let mut chosen = Vec::new();

    for _ in 0..max_tries {
        let mut pool = fillable.clone();
        pool.shuffle(&mut rng);
        chosen = pool.into_iter().take(count).collect();
        chosen.sort_unstable();
        if let Some(prev) = prev_blanks {
            if chosen.as_slice() != prev {
                break;
            }
        }
    }

    chosen
}

pub fn check_fill_answer(
    word: &str,
    blank_indices: &[usize],
    user_inputs: &HashMap<usize, String>,
) -> FillCheckResult {
    let chars: Vec<char> = word.chars().collect();
    let mut wrong_indices = Vec::new();

    for &idx in blank_indices {
        let expected = chars
            .get(idx)
            .map(|c| c.to_lowercase().to_string())
            .unwrap_or_default();
        let actual = user_inputs
            .get(&idx)
            .map(|s| s.trim().to_lowercase())
            .unwrap_or_default();
        if actual.is_empty() || actual != expected {
            wrong_indices.push(idx);
        }
    }

    FillCheckResult {
        is_correct: wrong_indices.is_empty(),
        wrong_indices,
    }
}

fn normalize_apostrophes(raw: &str) -> String {
    raw.chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{02BC}' | '\u{2032}' | '\u{FF07}' => '\'',
            _ => c,
        })
        .collect()
}

pub fn check_full_word_answer(word: &str, user_input: &str) -> bool {
    let expected: String = normalize_apostrophes(word)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let actual: String = normalize_apostrophes(user_input)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    !actual.is_empty() && actual.to_lowercase() == expected.to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blank_count_progresses_on_wrong_attempts() {
        assert_eq!(get_blank_count(10, 0), 4);
        assert_eq!(get_blank_count(10, 1), 6);
        assert_eq!(get_blank_count(10, 2), 8);
        assert_eq!(get_blank_count(10, 3), 10);
        assert_eq!(get_blank_count(2, 0), 1);
    }

    #[test]
    fn fill_check_validates_case_insensitively() {
        let mut inputs = HashMap::new();
        inputs.insert(0, "R".to_string());
        inputs.insert(3, "i".to_string());
        let res = check_fill_answer("resilient", &[0, 3], &inputs);
        assert!(res.is_correct);
        assert!(res.wrong_indices.is_empty());
    }

    #[test]
    fn min_hidden_chars_matches_leave_two_rule() {
        assert_eq!(get_min_hidden_chars(0), 0);
        assert_eq!(get_min_hidden_chars(1), 0);
        assert_eq!(get_min_hidden_chars(2), 1);
        assert_eq!(get_min_hidden_chars(3), 1);
        assert_eq!(get_min_hidden_chars(4), 2);
        assert_eq!(get_min_hidden_chars(9), 2);
    }

    #[test]
    fn hint_guard_stops_when_min_hidden_reached() {
        // "fast" has 4 fillable chars -> max 2 revealed
        let mut revealed = HashSet::new();
        let candidates = vec![0, 1, 2, 3];
        assert_eq!(get_remaining_hidden_count("fast", &revealed), 4);
        assert!(can_reveal_letter_hint("fast", &revealed));
        let first = pick_next_hint_index("fast", &candidates, &revealed);
        assert_eq!(first, Some(0));
        revealed.insert(0);

        let second = pick_next_hint_index("fast", &candidates, &revealed);
        assert_eq!(second, Some(1));
        revealed.insert(1);

        assert_eq!(get_remaining_hidden_count("fast", &revealed), 2);
        assert!(!can_reveal_letter_hint("fast", &revealed));
        assert_eq!(pick_next_hint_index("fast", &candidates, &revealed), None);

        // "apt" has 3 fillable chars -> max 2 revealed (leave 1 hidden)
        let mut apt_revealed = HashSet::new();
        let apt_candidates = vec![0, 1, 2];
        assert_eq!(pick_next_hint_index("apt", &apt_candidates, &apt_revealed), Some(0));
        apt_revealed.insert(0);
        assert_eq!(pick_next_hint_index("apt", &apt_candidates, &apt_revealed), Some(1));
        apt_revealed.insert(1);
        assert!(!can_reveal_letter_hint("apt", &apt_revealed));
        assert_eq!(pick_next_hint_index("apt", &apt_candidates, &apt_revealed), None);
    }

    #[test]
    fn hint_guard_ignores_spaces_and_hyphens() {
        // "well-known" has 9 fillable chars (hyphen at index 4 ignored)
        let fillable = get_fillable_indices("well-known");
        assert_eq!(fillable.len(), 9);
        let revealed: HashSet<usize> = fillable.iter().take(7).copied().collect();
        assert_eq!(get_remaining_hidden_count("well-known", &revealed), 2);
        assert!(!can_reveal_letter_hint("well-known", &revealed));
        assert_eq!(pick_next_hint_index("well-known", &fillable, &revealed), None);
    }
}
