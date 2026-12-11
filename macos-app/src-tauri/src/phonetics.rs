use serde::Deserialize;

use crate::models::{IpaToken, PhoneticInfo};

const IPA_VOWELS: &str = "iɪeɛæaɑɒɔoʊuʌəɚɜɝɨʉʏøœɐɶɯɤ";

fn is_ipa_vowel(ch: char) -> bool {
    IPA_VOWELS.contains(ch)
}

pub fn normalize_lookup_word(word: &str) -> String {
    let trimmed = word.trim().trim_matches(|c: char| {
        matches!(
            c,
            '.' | ',' | '!' | '?' | ';' | ':' | '"' | '“' | '”' | '‘' | '’' | '(' | ')' | '[' | ']' | '{' | '}'
        )
    });
    trimmed
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub fn normalize_ipa_string(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if (trimmed.starts_with('/') && trimmed.ends_with('/'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
    {
        return trimmed.to_string();
    }
    format!("/{trimmed}/")
}

fn count_vowel_nuclei(s: &str) -> usize {
    let mut count = 0;
    let mut in_nucleus = false;
    for ch in s.chars() {
        if is_ipa_vowel(ch) {
            if !in_nucleus {
                count += 1;
                in_nucleus = true;
            }
        } else if ch == 'ː' && in_nucleus {
            // Length mark belongs to current vowel nucleus
        } else {
            in_nucleus = false;
        }
    }
    count
}

fn strip_parenthesized(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0usize;
    for ch in s.chars() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out
}

pub fn tokenize_ipa_for_display(ipa: &str) -> Vec<IpaToken> {
    let normalized = normalize_ipa_string(ipa);
    if normalized.is_empty() {
        return Vec::new();
    }

    let chars: Vec<char> = normalized.chars().collect();
    let mut tokens = Vec::new();
    let mut plain_buf = String::new();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == 'ˈ' || ch == 'ˌ' {
            if !plain_buf.is_empty() {
                tokens.push(IpaToken {
                    token_type: "plain".to_string(),
                    text: std::mem::take(&mut plain_buf),
                });
            }

            let token_type = if ch == 'ˈ' { "primary" } else { "secondary" };
            let mut end = i + 1;
            let mut onset_len = 0;

            // Consume up to 4 non-vowel onset consonants before the stressed vowel nucleus
            while end < chars.len()
                && onset_len < 4
                && !is_ipa_vowel(chars[end])
                && !matches!(
                    chars[end],
                    'ˈ' | 'ˌ' | '.' | ' ' | '/' | '[' | ']' | '(' | ')'
                )
            {
                end += 1;
                onset_len += 1;
            }

            let vowel_start = end;
            while end < chars.len() && is_ipa_vowel(chars[end]) {
                end += 1;
            }
            if end > vowel_start && end < chars.len() && chars[end] == 'ː' {
                end += 1;
            }

            let final_end = if end > vowel_start { end } else { i + 1 };
            let text: String = chars[i..final_end].iter().collect();
            tokens.push(IpaToken {
                token_type: token_type.to_string(),
                text,
            });
            i = final_end;
        } else {
            plain_buf.push(ch);
            i += 1;
        }
    }

    if !plain_buf.is_empty() {
        tokens.push(IpaToken {
            token_type: "plain".to_string(),
            text: plain_buf,
        });
    }

    tokens
}

pub fn analyze_ipa_stress(ipa: &str) -> PhoneticInfo {
    let normalized = normalize_ipa_string(ipa);
    if normalized.is_empty() {
        return PhoneticInfo {
            ipa: String::new(),
            has_primary_stress: false,
            has_secondary_stress: false,
            primary_stress_syllable: None,
            total_syllables: 0,
            tokens: Vec::new(),
        };
    }

    let inner = normalized
        .trim_start_matches(['/', '['])
        .trim_end_matches(['/', ']'])
        .trim();
    let has_primary_stress = inner.contains('ˈ');
    let has_secondary_stress = inner.contains('ˌ');
    let tokens = tokenize_ipa_for_display(&normalized);

    if !has_primary_stress || inner.chars().any(char::is_whitespace) {
        return PhoneticInfo {
            ipa: normalized,
            has_primary_stress,
            has_secondary_stress,
            primary_stress_syllable: None,
            total_syllables: 0,
            tokens,
        };
    }

    let flattened: String = inner.chars().filter(|&c| c != '(' && c != ')').collect();
    let total_syllables = count_vowel_nuclei(&flattened);
    if total_syllables < 2 {
        return PhoneticInfo {
            ipa: normalized,
            has_primary_stress,
            has_secondary_stress,
            primary_stress_syllable: None,
            total_syllables,
            tokens,
        };
    }

    let primary_byte_idx = inner.find('ˈ').unwrap_or(0);
    let prefix = strip_parenthesized(&inner[..primary_byte_idx]);
    let syllables_before = count_vowel_nuclei(&prefix);

    PhoneticInfo {
        ipa: normalized,
        has_primary_stress,
        has_secondary_stress,
        primary_stress_syllable: Some(syllables_before + 1),
        total_syllables,
        tokens,
    }
}

#[derive(Debug, Deserialize)]
struct DatamuseEntry {
    word: String,
    #[serde(default)]
    tags: Vec<String>,
}

fn is_single_english_token(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_lowercase() || c == '\'' || c == '-')
}

async fn fetch_single_word_ipa(client: &reqwest::Client, word: &str) -> String {
    if !is_single_english_token(word) {
        return String::new();
    }
    let url = format!(
        "https://api.datamuse.com/words?sp={}&md=r&ipa=1&max=1",
        url::form_urlencoded::byte_serialize(word.as_bytes()).collect::<String>()
    );
    let Ok(res) = client.get(&url).send().await else {
        return String::new();
    };
    if !res.status().is_success() {
        return String::new();
    }
    let Ok(entries) = res.json::<Vec<DatamuseEntry>>().await else {
        return String::new();
    };
    let Some(exact) = entries
        .into_iter()
        .find(|e| e.word.eq_ignore_ascii_case(word))
    else {
        return String::new();
    };
    for tag in exact.tags {
        if let Some(raw) = tag.strip_prefix("ipa_pron:") {
            return normalize_ipa_string(raw);
        }
    }
    String::new()
}

pub async fn fetch_datamuse_ipa(client: &reqwest::Client, word: &str) -> String {
    let key = normalize_lookup_word(word);
    if key.is_empty() {
        return String::new();
    }

    if is_single_english_token(&key) {
        return fetch_single_word_ipa(client, &key).await;
    }

    let parts: Vec<&str> = key.split_whitespace().collect();
    if (2..=3).contains(&parts.len()) && parts.iter().all(|p| is_single_english_token(p)) {
        let mut resolved = Vec::with_capacity(parts.len());
        for part in parts {
            let ipa = fetch_single_word_ipa(client, part).await;
            if ipa.is_empty() {
                return String::new();
            }
            resolved.push(
                ipa.trim_start_matches(['/', '['])
                    .trim_end_matches(['/', ']'])
                    .to_string(),
            );
        }
        return format!("/{}/", resolved.join(" "));
    }

    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stress_analysis_finds_primary_syllable() {
        let info = analyze_ipa_stress("/rɪˈzɪljənt/");
        assert!(info.has_primary_stress);
        assert_eq!(info.primary_stress_syllable, Some(2));
        assert_eq!(info.total_syllables, 3);
        assert!(info.tokens.iter().any(|t| t.token_type == "primary"));
    }
}
