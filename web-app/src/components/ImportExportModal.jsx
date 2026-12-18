import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import { cleanWordText, normalizeWordKey } from '../utils/api';

function escapeCsvCell(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function escapeTsvCell(val) {
  return String(val ?? '').replace(/[\t\r\n]+/g, ' ').trim();
}

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseDelimitedLine(line, delimiter) {
  const cells = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseImportText(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const firstLine = lines[0];
  const delimiter = firstLine.includes('\t') ? '\t' : ',';
  const rows = lines.map((line) => parseDelimitedLine(line, delimiter));

  // Detect optional header row
  const headerLower = rows[0].map((c) => c.toLowerCase().replace(/\s+/g, ''));
  const hasHeader =
    headerLower.includes('word') ||
    headerLower.includes('meaning') ||
    headerLower.includes('từvựng');

  const dataRows = hasHeader ? rows.slice(1) : rows;
  const wordIdx = hasHeader ? Math.max(0, headerLower.indexOf('word')) : 0;
  const meaningIdx = hasHeader ? headerLower.indexOf('meaning') : 1;
  const contextIdx = hasHeader ? headerLower.indexOf('context') : 2;
  const phoneticIdx = hasHeader ? headerLower.indexOf('phonetic') : 3;
  const posIdx = hasHeader
    ? headerLower.findIndex((h) => h === 'partofspeech' || h === 'pos')
    : 4;

  return dataRows
    .map((cols) => ({
      word: cleanWordText(cols[wordIdx] || ''),
      meaning: meaningIdx >= 0 ? String(cols[meaningIdx] || '').trim() : '',
      context: contextIdx >= 0 ? String(cols[contextIdx] || '').trim() : '',
      phonetic: phoneticIdx >= 0 ? String(cols[phoneticIdx] || '').trim() : '',
      partOfSpeech: posIdx >= 0 ? String(cols[posIdx] || '').trim() : '',
    }))
    .filter((item) => Boolean(item.word));
}

export default function ImportExportModal({
  open,
  onClose,
  allWords = [],
  filteredWords = [],
  lang = 'English',
  onImportWords,
  t,
  closeAria,
}) {
  const [activeTab, setActiveTab] = useState('export'); // 'export' | 'import'
  const [exportScope, setExportScope] = useState('all'); // 'all' | 'filtered'
  const [rawImport, setRawImport] = useState('');
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !importing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, importing, onClose]);

  const parsedStats = useMemo(() => {
    const parsed = parseImportText(rawImport);
    const existingKeys = new Set(allWords.map((w) => normalizeWordKey(w.word)));
    const seenInFile = new Set();
    const fresh = [];
    let dupes = 0;

    for (const row of parsed) {
      const key = normalizeWordKey(row.word);
      if (!key || existingKeys.has(key) || seenInFile.has(key)) {
        dupes += 1;
      } else {
        seenInFile.add(key);
        fresh.push(row);
      }
    }
    return { total: parsed.length, fresh, dupes };
  }, [rawImport, allWords]);

  if (!open) return null;

  const targetWords = exportScope === 'filtered' ? filteredWords : allWords;
  const dateStamp = new Date().toISOString().slice(0, 10);
  const baseFilename = `notewords-${String(lang || 'english').toLowerCase()}-${dateStamp}`;

  const handleExportCsv = () => {
    const headers = [
      'word',
      'meaning',
      'context',
      'phonetic',
      'partOfSpeech',
      'sourceUrl',
      'repetition',
      'interval',
      'easeFactor',
      'nextReviewDate',
    ];
    const lines = [
      headers.join(','),
      ...targetWords.map((w) =>
        headers.map((h) => escapeCsvCell(w[h] ?? '')).join(',')
      ),
    ];
    triggerDownload(
      `${baseFilename}.csv`,
      '\uFEFF' + lines.join('\r\n'),
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    triggerDownload(
      `${baseFilename}.json`,
      JSON.stringify(targetWords, null, 2),
      'application/json;charset=utf-8'
    );
  };

  const handleExportAnkiTsv = () => {
    const lines = targetWords.map((w) => {
      const front = [w.word, w.phonetic, w.partOfSpeech ? `(${w.partOfSpeech})` : '']
        .filter(Boolean)
        .join(' ');
      const back = [w.meaning, w.context].filter(Boolean).join(' — ');
      return `${escapeTsvCell(front)}\t${escapeTsvCell(back)}`;
    });
    triggerDownload(
      `${baseFilename}-anki.tsv`,
      lines.join('\n'),
      'text/tab-separated-values;charset=utf-8'
    );
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setRawImport(String(reader.result || ''));
      setError('');
    };
    reader.readAsText(file);
  };

  const handleConfirmImport = async () => {
    if (parsedStats.fresh.length === 0) {
      setError(t.noNewWords);
      return;
    }
    setError('');
    setImporting(true);
    setProgress({ done: 0, total: parsedStats.fresh.length });
    try {
      await onImportWords(parsedStats.fresh, (done, total) => {
        setProgress({ done, total });
      });
      setRawImport('');
      onClose();
    } catch (err) {
      setError(err?.message || 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !importing) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-export-modal-title"
        className="w-full max-w-xl rounded-2xl border border-stone-200 bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <h2
            id="import-export-modal-title"
            className="nw-headword text-lg font-bold text-stone-900"
          >
            {t.modalTitle}
          </h2>
          <button
            type="button"
            disabled={importing}
            onClick={onClose}
            aria-label={closeAria}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-900 disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="mt-4 inline-flex rounded-xl border border-stone-200 bg-stone-50 p-0.5">
          {[
            { id: 'export', label: t.tabExport, icon: Download },
            { id: 'import', label: t.tabImport, icon: Upload },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                disabled={importing}
                onClick={() => {
                  setActiveTab(tab.id);
                  setError('');
                }}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-blue-700 text-white shadow-2xs'
                    : 'text-stone-700 hover:text-stone-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {activeTab === 'export' ? (
          <div className="mt-4 space-y-4">
            <p className="text-xs text-stone-600">{t.exportDesc(targetWords.length)}</p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setExportScope('all')}
                aria-pressed={exportScope === 'all'}
                className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                  exportScope === 'all'
                    ? 'border-blue-700 bg-blue-50 text-blue-800'
                    : 'border-stone-200 bg-white text-stone-700'
                }`}
              >
                {t.exportAllLabel(allWords.length)}
              </button>
              <button
                type="button"
                onClick={() => setExportScope('filtered')}
                aria-pressed={exportScope === 'filtered'}
                className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                  exportScope === 'filtered'
                    ? 'border-blue-700 bg-blue-50 text-blue-800'
                    : 'border-stone-200 bg-white text-stone-700'
                }`}
              >
                {t.exportFilteredLabel(filteredWords.length)}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <button
                type="button"
                disabled={targetWords.length === 0}
                onClick={handleExportCsv}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-xs font-semibold text-stone-800 transition-colors hover:bg-stone-50 disabled:opacity-50"
              >
                <FileSpreadsheet className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                <span>{t.exportCsvBtn}</span>
              </button>
              <button
                type="button"
                disabled={targetWords.length === 0}
                onClick={handleExportJson}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-xs font-semibold text-stone-800 transition-colors hover:bg-stone-50 disabled:opacity-50"
              >
                <Download className="h-4 w-4 text-blue-700" aria-hidden="true" />
                <span>{t.exportJsonBtn}</span>
              </button>
              <button
                type="button"
                disabled={targetWords.length === 0}
                onClick={handleExportAnkiTsv}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-xs font-semibold text-stone-800 transition-colors hover:bg-stone-50 disabled:opacity-50"
              >
                <Download className="h-4 w-4 text-indigo-700" aria-hidden="true" />
                <span>{t.exportAnkiBtn}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3.5">
            <p className="text-xs leading-relaxed text-stone-600">{t.importHint}</p>

            <div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-100">
                <Upload className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                <span>{t.chooseFileBtn}</span>
                <input
                  type="file"
                  accept=".csv,.tsv,.txt"
                  disabled={importing}
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
            </div>

            <textarea
              rows={5}
              disabled={importing}
              value={rawImport}
              onChange={(e) => {
                setRawImport(e.target.value);
                if (error) setError('');
              }}
              placeholder={t.pastePlaceholder}
              className="w-full rounded-xl border border-stone-300 bg-white p-3 font-mono text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
            />

            {parsedStats.total > 0 && (
              <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs">
                <p className="font-semibold text-stone-800">
                  {t.previewSummary(
                    parsedStats.total,
                    parsedStats.fresh.length,
                    parsedStats.dupes
                  )}
                </p>
                {parsedStats.fresh.length > 0 && (
                  <ul className="max-h-28 space-y-1 overflow-auto text-[11px] text-stone-700">
                    {parsedStats.fresh.slice(0, 8).map((row, idx) => (
                      <li key={idx} className="truncate">
                        <strong>{row.word}</strong>
                        {row.meaning ? ` — ${row.meaning}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={importing || parsedStats.fresh.length === 0}
                onClick={handleConfirmImport}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {importing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>{t.importingBtn(progress.done, progress.total)}</span>
                  </>
                ) : (
                  <>
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.importBtn(parsedStats.fresh.length)}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
