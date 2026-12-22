use std::collections::HashMap;
use std::sync::Arc;

use chrono::Utc;
use serde::Deserialize;
use tokio::sync::Semaphore;

use crate::models::WordSynonymsEntry;
use crate::storage::LocalStore;

const MAX_CONCURRENT_DATAMUSE: usize = 4;
const HIT_TTL_SECS: i64 = 14 * 24 * 60 * 60;
const MISS_TTL_SECS: i64 = 24 * 60 * 60;

#[derive(Debug, Deserialize)]
struct DatamuseItem {
    word: String,
}

pub fn normalize_synonym_key(raw: &str) -> String {
    raw.trim().to_lowercase()
}

fn is_cache_fresh(entry: &WordSynonymsEntry, now_ts: i64) -> bool {
    let has_data = !entry.synonyms.is_empty() || !entry.related.is_empty();
    let ttl = if has_data { HIT_TTL_SECS } else { MISS_TTL_SECS };
    now_ts.saturating_sub(entry.fetched_at) < ttl
}

async fn fetch_datamuse_list(http: &reqwest::Client, url: &str) -> Vec<String> {
    let Ok(resp) = http.get(url).send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(items) = resp.json::<Vec<DatamuseItem>>().await else {
        return Vec::new();
    };
    items
        .into_iter()
        .map(|i| i.word.trim().to_lowercase())
        .filter(|w| !w.is_empty())
        .collect()
}

pub async fn fetch_word_synonyms(http: &reqwest::Client, word: &str) -> (Vec<String>, Vec<String>) {
    let clean = normalize_synonym_key(word);
    if clean.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let encoded: String = url::form_urlencoded::byte_serialize(clean.as_bytes()).collect();
    let syn_url = format!("https://api.datamuse.com/words?rel_syn={encoded}&max=10");
    let ml_url = format!("https://api.datamuse.com/words?ml={encoded}&max=8");

    let (mut synonyms, mut related) =
        tokio::join!(fetch_datamuse_list(http, &syn_url), fetch_datamuse_list(http, &ml_url));

    synonyms.retain(|w| w != &clean);
    synonyms.dedup();
    related.retain(|w| w != &clean && !synonyms.contains(w));
    related.dedup();

    (synonyms, related)
}

pub async fn get_word_synonyms_batch(
    http: &reqwest::Client,
    store: &Arc<LocalStore>,
    words: Vec<String>,
) -> HashMap<String, WordSynonymsEntry> {
    let mut results = HashMap::new();
    let mut to_fetch = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let now_ts = Utc::now().timestamp();

    for raw in words {
        let key = normalize_synonym_key(&raw);
        if key.is_empty() || !seen.insert(key.clone()) {
            continue;
        }
        if let Ok(Some(cached)) = store.get_word_synonyms(&key) {
            if is_cache_fresh(&cached, now_ts) {
                results.insert(key, cached);
                continue;
            }
        }
        to_fetch.push(key);
    }

    if to_fetch.is_empty() {
        return results;
    }

    let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_DATAMUSE));
    let mut handles = Vec::with_capacity(to_fetch.len());

    for key in to_fetch {
        let sem = Arc::clone(&semaphore);
        let client = http.clone();
        let db = Arc::clone(store);
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await.ok()?;
            let (synonyms, related) = fetch_word_synonyms(&client, &key).await;
            let entry = WordSynonymsEntry {
                word: key.clone(),
                synonyms,
                related,
                fetched_at: Utc::now().timestamp(),
            };
            let _ = db.upsert_word_synonyms(&entry);
            Some((key, entry))
        }));
    }

    for handle in handles {
        if let Ok(Some((key, entry))) = handle.await {
            results.insert(key, entry);
        }
    }

    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_synonym_key_and_checks_ttl() {
        assert_eq!(normalize_synonym_key("  Resilient  "), "resilient");
        let fresh_hit = WordSynonymsEntry {
            word: "rapid".into(),
            synonyms: vec!["fast".into()],
            related: vec![],
            fetched_at: 1_000_000,
        };
        assert!(is_cache_fresh(&fresh_hit, 1_000_000 + 60));
        assert!(!is_cache_fresh(&fresh_hit, 1_000_000 + HIT_TTL_SECS));

        let stale_miss = WordSynonymsEntry {
            word: "xyzzy".into(),
            synonyms: vec![],
            related: vec![],
            fetched_at: 1_000_000,
        };
        assert!(is_cache_fresh(&stale_miss, 1_000_000 + 60));
        assert!(!is_cache_fresh(&stale_miss, 1_000_000 + MISS_TTL_SECS));
    }
}
