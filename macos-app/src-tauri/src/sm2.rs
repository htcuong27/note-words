use chrono::{Duration, Local, NaiveDate, Utc};

use crate::models::{IntervalPreviews, Sm2Result, Word};

pub const RATING_AGAIN: i32 = 1;
pub const RATING_HARD: i32 = 3;
pub const RATING_GOOD: i32 = 4;
pub const RATING_EASY: i32 = 5;

pub const SM2_SPEED_STANDARD: &str = "standard";
pub const SM2_SPEED_GENTLE: &str = "gentle";

const DEFAULT_EASE_FACTOR: f64 = 2.5;
const MIN_EASE_FACTOR: f64 = 1.3;
const HARD_INTERVAL_MULTIPLIER: f64 = 1.2;
const EASY_INTERVAL_BONUS: f64 = 1.3;

pub fn get_today_date_string() -> String {
    Local::now().date_naive().format("%Y-%m-%d").to_string()
}

pub fn is_word_due_on(word: &Word, today_yyyy_mm_dd: &str) -> bool {
    let date = word.next_review_date.trim();
    if date.is_empty() {
        return true;
    }
    let prefix = if date.len() >= 10 { &date[..10] } else { date };
    prefix <= today_yyyy_mm_dd
}

fn normalize_quality(quality: i32) -> i32 {
    quality.clamp(0, 5)
}

fn normalize_ease_factor(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        DEFAULT_EASE_FACTOR
    } else {
        raw.max(MIN_EASE_FACTOR)
    }
}

fn compute_next_ease_factor(ease_factor: f64, q: i32) -> f64 {
    let diff = (5 - q) as f64;
    let delta = 0.1 - diff * (0.08 + diff * 0.02);
    let next = (ease_factor + delta).max(MIN_EASE_FACTOR);
    (next * 100.0).round() / 100.0
}

fn compute_passing_interval(
    repetition: i64,
    previous_interval: i64,
    next_ease_factor: f64,
    q: i32,
    speed: &str,
) -> i64 {
    if speed.eq_ignore_ascii_case(SM2_SPEED_GENTLE) {
        if repetition == 0 {
            if q >= RATING_EASY {
                return 3;
            }
            return 1;
        }
        if repetition == 1 && previous_interval <= 3 {
            if q >= RATING_EASY {
                return 6;
            }
            if q >= RATING_GOOD {
                return 3;
            }
            return 2;
        }
        if repetition == 2 && previous_interval <= 6 {
            if q >= RATING_EASY {
                return 10;
            }
            if q >= RATING_GOOD {
                return 6;
            }
            return 4;
        }
    } else {
        if repetition == 0 {
            if q >= RATING_EASY {
                return 4;
            }
            if q >= RATING_GOOD {
                return 2;
            }
            return 1;
        }

        if repetition == 1 && previous_interval <= 2 {
            if q >= RATING_EASY {
                return 8;
            }
            if q >= RATING_GOOD {
                return 6;
            }
            return 4;
        }
    }

    let safe_interval = previous_interval.max(1);
    let hard_interval = (safe_interval + 1)
        .max(((safe_interval as f64) * HARD_INTERVAL_MULTIPLIER).round() as i64);
    if q < RATING_GOOD {
        return hard_interval;
    }

    let good_interval = (hard_interval + 1)
        .max(((safe_interval as f64) * next_ease_factor).round() as i64);
    if q < RATING_EASY {
        return good_interval;
    }

    (good_interval + 1)
        .max(((safe_interval as f64) * next_ease_factor * EASY_INTERVAL_BONUS).round() as i64)
}

pub fn calculate_sm2_at_with_speed(
    card: &Word,
    quality: i32,
    today: NaiveDate,
    speed: &str,
) -> Sm2Result {
    let q = normalize_quality(quality);
    let mut repetition = card.repetition.max(0);
    let previous_interval = card.interval.max(0);
    let mut ease_factor = normalize_ease_factor(card.ease_factor);

    let interval = if q < RATING_HARD {
        repetition = 0;
        1
    } else {
        ease_factor = compute_next_ease_factor(ease_factor, q);
        let next_interval =
            compute_passing_interval(repetition, previous_interval, ease_factor, q, speed);
        repetition += 1;
        next_interval
    };

    let next_date = today + Duration::days(interval);
    let next_review_date = next_date.format("%Y-%m-%d").to_string();

    Sm2Result {
        repetition,
        interval,
        ease_factor,
        next_review_date,
        last_reviewed_at: Utc::now().to_rfc3339(),
    }
}

#[allow(dead_code)]
pub fn calculate_sm2_at(card: &Word, quality: i32, today: NaiveDate) -> Sm2Result {
    calculate_sm2_at_with_speed(card, quality, today, SM2_SPEED_STANDARD)
}

pub fn calculate_sm2_with_speed(card: &Word, quality: i32, speed: &str) -> Sm2Result {
    calculate_sm2_at_with_speed(card, quality, Local::now().date_naive(), speed)
}

#[allow(dead_code)]
pub fn calculate_sm2(card: &Word, quality: i32) -> Sm2Result {
    calculate_sm2_with_speed(card, quality, SM2_SPEED_STANDARD)
}

pub fn format_interval_label(days: i64, ui_lang: &str) -> String {
    if ui_lang == "en" {
        if days <= 1 {
            return "1 day".to_string();
        }
        if days < 30 {
            return format!("{days} days");
        }
        let months = ((days as f64 / 30.0) * 10.0).round() / 10.0;
        return format!("{months} mo");
    }

    if days <= 1 {
        return "1 ngày".to_string();
    }
    if days < 30 {
        return format!("{days} ngày");
    }
    let months = ((days as f64 / 30.0) * 10.0).round() / 10.0;
    format!("{months} tháng")
}

pub fn preview_next_intervals_with_speed(
    card: &Word,
    ui_lang: &str,
    speed: &str,
) -> IntervalPreviews {
    let today = Local::now().date_naive();
    IntervalPreviews {
        again: format_interval_label(
            calculate_sm2_at_with_speed(card, RATING_AGAIN, today, speed).interval,
            ui_lang,
        ),
        hard: format_interval_label(
            calculate_sm2_at_with_speed(card, RATING_HARD, today, speed).interval,
            ui_lang,
        ),
        good: format_interval_label(
            calculate_sm2_at_with_speed(card, RATING_GOOD, today, speed).interval,
            ui_lang,
        ),
        easy: format_interval_label(
            calculate_sm2_at_with_speed(card, RATING_EASY, today, speed).interval,
            ui_lang,
        ),
    }
}

#[allow(dead_code)]
pub fn preview_next_intervals(card: &Word, ui_lang: &str) -> IntervalPreviews {
    preview_next_intervals_with_speed(card, ui_lang, SM2_SPEED_STANDARD)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_word(rep: i64, interval: i64, ef: f64) -> Word {
        Word {
            id: "w1".into(),
            word: "resilient".into(),
            meaning: "kiên cường".into(),
            context: String::new(),
            source_url: String::new(),
            created_at: String::new(),
            repetition: rep,
            interval,
            ease_factor: ef,
            next_review_date: "2026-12-11".into(),
            last_reviewed_at: String::new(),
            phonetic: String::new(),
            owner_email: String::new(),
            part_of_speech: String::new(),
        }
    }

    #[test]
    fn sm2_initial_card_progression() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 11).unwrap();
        let card = sample_word(0, 0, 2.5);

        let again = calculate_sm2_at(&card, RATING_AGAIN, today);
        assert_eq!(again.repetition, 0);
        assert_eq!(again.interval, 1);
        assert_eq!(again.ease_factor, 2.5);
        assert_eq!(again.next_review_date, "2026-12-12");

        let hard = calculate_sm2_at(&card, RATING_HARD, today);
        assert_eq!(hard.repetition, 1);
        assert_eq!(hard.interval, 1);
        assert_eq!(hard.ease_factor, 2.36);

        let good = calculate_sm2_at(&card, RATING_GOOD, today);
        assert_eq!(good.repetition, 1);
        assert_eq!(good.interval, 2);
        assert_eq!(good.ease_factor, 2.5);
        assert_eq!(good.next_review_date, "2026-12-13");

        let easy = calculate_sm2_at(&card, RATING_EASY, today);
        assert_eq!(easy.repetition, 1);
        assert_eq!(easy.interval, 4);
        assert_eq!(easy.ease_factor, 2.6);
        assert_eq!(easy.next_review_date, "2026-12-15");
    }

    #[test]
    fn sm2_second_review_progression() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 11).unwrap();
        let card = sample_word(1, 2, 2.5);

        assert_eq!(calculate_sm2_at(&card, RATING_HARD, today).interval, 4);
        assert_eq!(calculate_sm2_at(&card, RATING_GOOD, today).interval, 6);
        assert_eq!(calculate_sm2_at(&card, RATING_EASY, today).interval, 8);
    }

    #[test]
    fn due_check_works() {
        let card = sample_word(0, 0, 2.5);
        assert!(is_word_due_on(&card, "2026-12-11"));
        assert!(is_word_due_on(&card, "2026-12-12"));
        assert!(!is_word_due_on(&card, "2026-12-10"));
    }

    #[test]
    fn sm2_gentle_schedule_uses_softer_early_steps() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 11).unwrap();

        let rep0 = sample_word(0, 0, 2.5);
        assert_eq!(
            calculate_sm2_at_with_speed(&rep0, RATING_HARD, today, SM2_SPEED_GENTLE).interval,
            1
        );
        assert_eq!(
            calculate_sm2_at_with_speed(&rep0, RATING_GOOD, today, SM2_SPEED_GENTLE).interval,
            1
        );
        assert_eq!(
            calculate_sm2_at_with_speed(&rep0, RATING_EASY, today, SM2_SPEED_GENTLE).interval,
            3
        );

        let rep1 = sample_word(1, 1, 2.5);
        assert_eq!(
            calculate_sm2_at_with_speed(&rep1, RATING_HARD, today, SM2_SPEED_GENTLE).interval,
            2
        );
        assert_eq!(
            calculate_sm2_at_with_speed(&rep1, RATING_GOOD, today, SM2_SPEED_GENTLE).interval,
            3
        );
        assert_eq!(
            calculate_sm2_at_with_speed(&rep1, RATING_EASY, today, SM2_SPEED_GENTLE).interval,
            6
        );

        let rep2 = sample_word(2, 3, 2.5);
        assert_eq!(
            calculate_sm2_at_with_speed(&rep2, RATING_HARD, today, SM2_SPEED_GENTLE).interval,
            4
        );
        assert_eq!(
            calculate_sm2_at_with_speed(&rep2, RATING_GOOD, today, SM2_SPEED_GENTLE).interval,
            6
        );
        assert_eq!(
            calculate_sm2_at_with_speed(&rep2, RATING_EASY, today, SM2_SPEED_GENTLE).interval,
            10
        );
    }
}
