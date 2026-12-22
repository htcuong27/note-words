/**
 * Zero-cost Synonym & Collocation Client + Union-Find Semantic Clustering.
 *
 * - Queries Datamuse API (`rel_syn`, `ml`, `rel_jjb`, `rel_jja`, `rel_trg`)
 *   with bounded concurrency (max 4 concurrent fetches).
 * - Persists a compact TTL + LRU cache in localStorage (`NOTE_WORD_SYNONYMS_CACHE_V1`):
 *   14-day TTL for hits, 24-hour TTL for misses, max 500 entries.
 * - Clusters words in the user's vocabulary using Union-Find combining:
 *   1) English Datamuse synonym graph (direct edge or >= 2 shared bridge synonyms)
 *   2) Vietnamese meaning overlap (shared core phrase + same part of speech)
 *   with soft cluster size capping (splitting oversized clusters by similarity).
 */

import { parsePartOfSpeech } from './partOfSpeech.js';

export const SYNONYMS_CACHE_KEY = 'NOTE_WORD_SYNONYMS_CACHE_V1';
const HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CACHE_ENTRIES = 500;
const MAX_CONCURRENT_FETCHES = 4;
const MAX_CLUSTER_SIZE = 10;
const PERSIST_DEBOUNCE_MS = 400;

const DATAMUSE_BASE_URL = 'https://api.datamuse.com/words';

const VI_STOP_WORDS = new Set([
  'của',
  'và',
  'hoặc',
  'hay',
  'là',
  'có',
  'được',
  'bị',
  'cho',
  'với',
  'trong',
  'ngoài',
  'trên',
  'dưới',
  'một',
  'những',
  'các',
  'này',
  'đó',
  'kia',
  'rất',
  'quá',
  'lắm',
  'không',
  'chưa',
  'đã',
  'sẽ',
  'đang',
  'khi',
  'nếu',
  'thì',
  'mà',
  'vì',
  'do',
  'bởi',
  'như',
  'từ',
  'đến',
  'về',
  'tại',
  'làm',
  'sự',
  'việc',
  'tính',
  'người',
  'cách',
  'ra',
  'vào',
  'lên',
  'xuống',
  'đi',
  'lại',
  'để',
  'một cách',
  'ai đó',
  'cái gì',
  'gì đó',
  'điều gì',
]);

// memoryCache: key -> { kind: 'syn'|'col', data: object, expiresAt: number }
const memoryCache = new Map();
const inflightMap = new Map();
const fetchQueue = [];
let activeFetches = 0;
let storageLoaded = false;
let persistTimer = null;
let persistDirty = false;
let flushListenersAttached = false;

function normalizeWord(word) {
  return String(word || '')
    .trim()
    .replace(/^[.,!?;:"“”‘’()[\]{}]+|[.,!?;:"“”‘’()[\]{}]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function loadStorageCacheOnce() {
  if (storageLoaded) return;
  storageLoaded = true;
  if (typeof localStorage === 'undefined') return;

  try {
    const raw = localStorage.getItem(SYNONYMS_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;

    const now = Date.now();
    let pruned = false;
    for (const [key, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') {
        pruned = true;
        continue;
      }
      const expiresAt = Number(entry.e) || 0;
      if (expiresAt > now && entry.d && typeof entry.d === 'object') {
        memoryCache.set(key, { data: entry.d, expiresAt });
      } else {
        pruned = true;
      }
    }

    if (pruned || memoryCache.size > MAX_CACHE_ENTRIES) {
      persistStorageCache();
    }
  } catch {
    // Ignore storage read errors
  }
}

function persistStorageCache() {
  persistDirty = false;
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (typeof localStorage === 'undefined') return;

  try {
    const now = Date.now();
    for (const [k, v] of memoryCache.entries()) {
      if (!v || v.expiresAt <= now) {
        memoryCache.delete(k);
      }
    }

    while (memoryCache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = memoryCache.keys().next().value;
      if (oldestKey === undefined) break;
      memoryCache.delete(oldestKey);
    }

    if (memoryCache.size === 0) {
      localStorage.removeItem(SYNONYMS_CACHE_KEY);
      return;
    }

    const compact = {};
    for (const [k, v] of memoryCache.entries()) {
      compact[k] = { d: v.data, e: v.expiresAt };
    }
    localStorage.setItem(SYNONYMS_CACHE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function attachFlushListenersOnce() {
  if (flushListenersAttached || typeof window === 'undefined') return;
  flushListenersAttached = true;

  const flushIfDirty = () => {
    if (persistDirty) {
      persistStorageCache();
    }
  };

  window.addEventListener('pagehide', flushIfDirty);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushIfDirty();
      }
    });
  }
}

function schedulePersistStorageCache() {
  persistDirty = true;
  attachFlushListenersOnce();
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistStorageCache();
  }, PERSIST_DEBOUNCE_MS);
}

function getCacheEntry(key) {
  loadStorageCacheOnce();
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryCache.delete(key);
    schedulePersistStorageCache();
    return null;
  }
  // Refresh LRU order
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry.data;
}

function setCacheEntry(key, data, isHit) {
  loadStorageCacheOnce();
  const ttl = isHit ? HIT_TTL_MS : MISS_TTL_MS;
  memoryCache.delete(key);
  memoryCache.set(key, {
    data,
    expiresAt: Date.now() + ttl,
  });
  schedulePersistStorageCache();
}

function runWithConcurrency(task) {
  return new Promise((resolve, reject) => {
    const execute = async () => {
      activeFetches += 1;
      try {
        resolve(await task());
      } catch (err) {
        reject(err);
      } finally {
        activeFetches -= 1;
        if (fetchQueue.length > 0) {
          const next = fetchQueue.shift();
          next();
        }
      }
    };

    if (activeFetches < MAX_CONCURRENT_FETCHES) {
      execute();
    } else {
      fetchQueue.push(execute);
    }
  });
}

async function queryDatamuse(param, word, max = 10) {
  const url = `${DATAMUSE_BASE_URL}?${param}=${encodeURIComponent(word)}&max=${max}`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const json = await res.json();
  if (!Array.isArray(json)) return [];

  const seen = new Set();
  const results = [];
  for (const item of json) {
    const w = normalizeWord(item?.word);
    if (!w || w === word || seen.has(w)) continue;
    seen.add(w);
    results.push(w);
  }
  return results;
}

/**
 * Fetch synonyms (`rel_syn`) and closely related words (`ml`) from Datamuse API.
 * Uses persistent TTL/LRU cache (`NOTE_WORD_SYNONYMS_CACHE_V1`) and concurrency cap (4).
 */
export async function fetchSynonyms(word) {
  const normalized = normalizeWord(word);
  if (!normalized) {
    return { word: '', synonyms: [], related: [], fetchedAt: 0 };
  }

  const cacheKey = `syn:${normalized}`;
  const cached = getCacheEntry(cacheKey);
  if (cached) return cached;

  if (inflightMap.has(cacheKey)) {
    return inflightMap.get(cacheKey);
  }

  const promise = runWithConcurrency(async () => {
    try {
      const [synonyms, related] = await Promise.all([
        queryDatamuse('rel_syn', normalized, 10),
        queryDatamuse('ml', normalized, 8),
      ]);

      const filteredRelated = related.filter((w) => !synonyms.includes(w));
      const payload = {
        word: normalized,
        synonyms,
        related: filteredRelated,
        fetchedAt: Date.now(),
      };
      const isHit = synonyms.length > 0 || filteredRelated.length > 0;
      setCacheEntry(cacheKey, payload, isHit);
      return payload;
    } catch {
      const miss = {
        word: normalized,
        synonyms: [],
        related: [],
        fetchedAt: Date.now(),
      };
      setCacheEntry(cacheKey, miss, false);
      return miss;
    } finally {
      inflightMap.delete(cacheKey);
    }
  });

  inflightMap.set(cacheKey, promise);
  return promise;
}

/**
 * Fetch collocations (`rel_jjb`, `rel_jja`, `rel_trg`) from Datamuse API.
 * Uses persistent TTL/LRU cache (`NOTE_WORD_SYNONYMS_CACHE_V1`) and concurrency cap (4).
 */
export async function fetchCollocations(word) {
  const normalized = normalizeWord(word);
  if (!normalized) {
    return {
      word: '',
      adjectives: [],
      nouns: [],
      triggers: [],
      collocations: [],
      fetchedAt: 0,
    };
  }

  const cacheKey = `col:${normalized}`;
  const cached = getCacheEntry(cacheKey);
  if (cached) return cached;

  if (inflightMap.has(cacheKey)) {
    return inflightMap.get(cacheKey);
  }

  const promise = runWithConcurrency(async () => {
    try {
      const [adjectives, nouns, triggers] = await Promise.all([
        queryDatamuse('rel_jjb', normalized, 6),
        queryDatamuse('rel_jja', normalized, 6),
        queryDatamuse('rel_trg', normalized, 6),
      ]);

      // Build concise 2-word phrase collocations + contextual triggers
      const phrases = [];
      const seen = new Set();
      const pushUnique = (val) => {
        const clean = String(val || '').trim();
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        phrases.push(clean);
      };

      for (const adj of adjectives.slice(0, 3)) {
        pushUnique(`${adj} ${normalized}`);
      }
      for (const noun of nouns.slice(0, 3)) {
        pushUnique(`${normalized} ${noun}`);
      }
      for (const trig of triggers.slice(0, 3)) {
        if (phrases.length >= 6) break;
        pushUnique(trig);
      }

      const payload = {
        word: normalized,
        adjectives,
        nouns,
        triggers,
        collocations: phrases.slice(0, 6),
        fetchedAt: Date.now(),
      };
      const isHit =
        adjectives.length > 0 || nouns.length > 0 || triggers.length > 0;
      setCacheEntry(cacheKey, payload, isHit);
      return payload;
    } catch {
      const miss = {
        word: normalized,
        adjectives: [],
        nouns: [],
        triggers: [],
        collocations: [],
        fetchedAt: Date.now(),
      };
      setCacheEntry(cacheKey, miss, false);
      return miss;
    } finally {
      inflightMap.delete(cacheKey);
    }
  });

  inflightMap.set(cacheKey, promise);
  return promise;
}

/**
 * Normalize Vietnamese meaning into core semantic phrases for overlap matching.
 */
function extractMeaningPhrases(meaning) {
  const raw = String(meaning || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ');

  const parts = raw.split(/[,;/|\n•]+/);
  const phrases = new Set();

  for (const part of parts) {
    const cleaned = part
      .replace(/[.,!?:;"“”‘’()[\]{}–—-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 3) continue;
    if (VI_STOP_WORDS.has(cleaned)) continue;

    // Strip leading single-word stop words if multi-word
    const tokens = cleaned.split(' ').filter(Boolean);
    while (tokens.length > 1 && VI_STOP_WORDS.has(tokens[0])) {
      tokens.shift();
    }
    const normalized = tokens.join(' ').trim();
    if (normalized.length >= 3 && !VI_STOP_WORDS.has(normalized)) {
      phrases.add(normalized);
    }
  }

  return Array.from(phrases);
}

function getNormalizedPosSet(wordObj) {
  const parsed = parsePartOfSpeech(wordObj?.partOfSpeech || wordObj?.pos || '');
  const set = new Set();
  for (const item of parsed) {
    if (item) set.add(String(item).toLowerCase());
  }
  return set;
}

function hasCompatiblePos(posSetA, posSetB) {
  if (posSetA.size === 0 || posSetB.size === 0) return false;
  for (const p of posSetA) {
    if (posSetB.has(p)) return true;
  }
  return false;
}

function readSynonymsEntry(synonymsMap, normalizedWord) {
  if (!synonymsMap || !normalizedWord) {
    return { synonyms: [], related: [] };
  }
  const raw =
    synonymsMap instanceof Map
      ? synonymsMap.get(normalizedWord)
      : synonymsMap[normalizedWord];

  if (!raw) return { synonyms: [], related: [] };
  if (Array.isArray(raw)) {
    return {
      synonyms: raw.map(normalizeWord).filter(Boolean),
      related: [],
    };
  }
  return {
    synonyms: Array.isArray(raw.synonyms)
      ? raw.synonyms.map(normalizeWord).filter(Boolean)
      : [],
    related: Array.isArray(raw.related)
      ? raw.related.map(normalizeWord).filter(Boolean)
      : [],
  };
}

function computePairScore(nodeA, nodeB) {
  let score = 0;
  const reasons = [];

  // 1) Direct Datamuse synonym edge (strongest)
  if (nodeA.synSet.has(nodeB.norm) || nodeB.synSet.has(nodeA.norm)) {
    score += 4;
    reasons.push('direct_syn');
  }

  // 2) Shared bridge synonyms (>= 2 shared)
  let sharedSyns = 0;
  if (nodeA.synSet.size > 0 && nodeB.synSet.size > 0) {
    for (const s of nodeA.synSet) {
      if (nodeB.synSet.has(s)) {
        sharedSyns += 1;
        if (sharedSyns >= 2) break;
      }
    }
    if (sharedSyns >= 2) {
      score += 2.5;
      reasons.push('bridge_syn');
    }
  }

  // 3) Vietnamese meaning phrase overlap (same POS)
  const sharedMeanings = [];
  if (hasCompatiblePos(nodeA.posSet, nodeB.posSet)) {
    for (const m of nodeA.meaningPhrases) {
      if (nodeB.meaningSet.has(m)) {
        sharedMeanings.push(m);
      }
    }
    if (sharedMeanings.length > 0) {
      score += Math.min(3.5, 2 + (sharedMeanings.length - 1) * 0.75);
      reasons.push('vi_meaning');
    }
  }

  return { score, reasons, sharedMeanings };
}

class UnionFind {
  constructor(n) {
    this.parent = Array.from({ length: n }, (_, i) => i);
    this.rank = new Array(n).fill(0);
  }

  find(x) {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root];
    }
    let cur = x;
    while (this.parent[cur] !== root) {
      const next = this.parent[cur];
      this.parent[cur] = root;
      cur = next;
    }
    return root;
  }

  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    if (this.rank[ra] < this.rank[rb]) {
      this.parent[ra] = rb;
    } else if (this.rank[ra] > this.rank[rb]) {
      this.parent[rb] = ra;
    } else {
      this.parent[rb] = ra;
      this.rank[ra] += 1;
    }
    return true;
  }
}

/**
 * Softly split an oversized cluster (> MAX_CLUSTER_SIZE) into cohesive sub-clusters
 * by greedily grouping the highest-scoring pairs together.
 */
function splitOversizedGroup(memberIndices, nodes, edgeWeights) {
  if (memberIndices.length <= MAX_CLUSTER_SIZE) {
    return [memberIndices];
  }

  const remaining = new Set(memberIndices);
  const subGroups = [];

  const getWeight = (a, b) => {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    return edgeWeights.get(`${lo}:${hi}`) || 0;
  };

  while (remaining.size > 0) {
    // Pick seed with highest total internal weight among remaining nodes
    let seed = -1;
    let bestSeedScore = -1;
    for (const idx of remaining) {
      let total = 0;
      for (const other of remaining) {
        if (other !== idx) total += getWeight(idx, other);
      }
      if (total > bestSeedScore) {
        bestSeedScore = total;
        seed = idx;
      }
    }

    const group = [seed];
    remaining.delete(seed);

    while (group.length < MAX_CLUSTER_SIZE && remaining.size > 0) {
      let bestCandidate = -1;
      let bestScore = -1;
      for (const cand of remaining) {
        let sum = 0;
        for (const member of group) {
          sum += getWeight(cand, member);
        }
        if (sum > bestScore) {
          bestScore = sum;
          bestCandidate = cand;
        }
      }
      if (bestCandidate === -1 || bestScore <= 0) break;
      group.push(bestCandidate);
      remaining.delete(bestCandidate);
    }

    if (group.length >= 2) {
      subGroups.push(group);
    } else {
      // Single leftover node: attach to smallest sub-group only if it has a link and room
      const lone = group[0];
      let targetGroup = null;
      let bestAttach = 0;
      for (const g of subGroups) {
        if (g.length >= MAX_CLUSTER_SIZE) continue;
        let sum = 0;
        for (const m of g) sum += getWeight(lone, m);
        if (sum > bestAttach) {
          bestAttach = sum;
          targetGroup = g;
        }
      }
      if (targetGroup) {
        targetGroup.push(lone);
      }
    }
  }

  return subGroups.filter((g) => g.length >= 2);
}

function buildClusterObject(groupIndices, nodes, clusterIndex) {
  const words = groupIndices.map((idx) => nodes[idx].raw);
  const wordIdSet = new Set(groupIndices.map((idx) => String(nodes[idx].id)));
  const memberNormSet = new Set(groupIndices.map((idx) => nodes[idx].norm));

  // Count shared Vietnamese meaning phrases to name the cluster
  const meaningCounts = new Map();
  const posCounts = new Map();
  const suggestionCounts = new Map();

  for (const idx of groupIndices) {
    const node = nodes[idx];
    for (const phrase of node.meaningPhrases) {
      meaningCounts.set(phrase, (meaningCounts.get(phrase) || 0) + 1);
    }
    for (const pos of node.posSet) {
      posCounts.set(pos, (posCounts.get(pos) || 0) + 1);
    }
    for (const syn of node.rawSynonyms) {
      if (!memberNormSet.has(syn)) {
        suggestionCounts.set(syn, (suggestionCounts.get(syn) || 0) + 1);
      }
    }
  }

  const sharedMeanings = Array.from(meaningCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .filter(([, count]) => count >= 2)
    .map(([phrase]) => phrase);

  const fallbackMeaning = Array.from(meaningCounts.entries()).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
  )[0]?.[0];

  const dominantPos = Array.from(posCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '';

  const rawLabel =
    sharedMeanings.slice(0, 2).join(' · ') ||
    fallbackMeaning ||
    words
      .slice(0, 2)
      .map((w) => w.word)
      .join(' / ');

  const label = rawLabel
    ? rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1)
    : `Group ${clusterIndex + 1}`;

  const suggestedWords = Array.from(suggestionCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([w]) => w);

  const stableKey = groupIndices
    .map((idx) => nodes[idx].norm)
    .sort()
    .slice(0, 3)
    .join('-');

  return {
    id: `cluster-${stableKey}-${clusterIndex}`,
    label,
    partOfSpeech: dominantPos,
    sharedMeanings: sharedMeanings.slice(0, 4),
    words,
    wordIds: Array.from(wordIdSet),
    suggestedWords,
  };
}

/**
 * Build semantic synonym clusters from vocabulary words + Datamuse synonym data.
 *
 * @param {Array<object>} words - Vocabulary entries ({ id, word, meaning, partOfSpeech, ... })
 * @param {Map<string, object|string[]>|Record<string, object|string[]>} synonymsMap
 * @returns {Array<object>} Sorted clusters (each with >= 2 words)
 */
export function buildSynonymClusters(words = [], synonymsMap = new Map()) {
  if (!Array.isArray(words) || words.length < 2) return [];

  const nodes = words.map((raw, idx) => {
    const norm = normalizeWord(raw?.word);
    const entry = readSynonymsEntry(synonymsMap, norm);
    const synSet = new Set([...entry.synonyms, ...entry.related]);
    const meaningPhrases = extractMeaningPhrases(raw?.meaning);
    return {
      idx,
      id: raw?.id ?? norm ?? String(idx),
      norm,
      raw,
      rawSynonyms: entry.synonyms,
      synSet,
      posSet: getNormalizedPosSet(raw),
      meaningPhrases,
      meaningSet: new Set(meaningPhrases),
    };
  });

  const uf = new UnionFind(nodes.length);
  const edgeWeights = new Map();

  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      if (!nodes[i].norm || !nodes[j].norm) continue;
      if (nodes[i].norm === nodes[j].norm) continue;

      const { score } = computePairScore(nodes[i], nodes[j]);
      if (score >= 2) {
        uf.union(i, j);
        edgeWeights.set(`${i}:${j}`, score);
      }
    }
  }

  // Group indices by Union-Find root
  const components = new Map();
  for (let i = 0; i < nodes.length; i += 1) {
    const root = uf.find(i);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(i);
  }

  const finalGroups = [];
  for (const indices of components.values()) {
    if (indices.length < 2) continue;
    if (indices.length > MAX_CLUSTER_SIZE) {
      finalGroups.push(...splitOversizedGroup(indices, nodes, edgeWeights));
    } else {
      finalGroups.push(indices);
    }
  }

  const clusters = finalGroups.map((group, i) => buildClusterObject(group, nodes, i));
  clusters.sort((a, b) => b.words.length - a.words.length || a.label.localeCompare(b.label));
  return clusters;
}

/**
 * Find the cluster containing a given wordId.
 */
export function findClusterForWord(wordId, clusters = []) {
  if (wordId === undefined || wordId === null || !Array.isArray(clusters)) {
    return null;
  }
  const target = String(wordId);
  for (const cluster of clusters) {
    if (!cluster) continue;
    if (Array.isArray(cluster.wordIds) && cluster.wordIds.includes(target)) {
      return cluster;
    }
    if (
      Array.isArray(cluster.words) &&
      cluster.words.some((w) => String(w?.id ?? '') === target)
    ) {
      return cluster;
    }
  }
  return null;
}
