import { useEffect, useMemo, useState } from 'react';
import { getUser } from '../utils/auth';

// Browser-tab storage so filters survive moving between pages and a hard refresh.
// Kept per signed-in user, so a different login in the same tab starts clean.
function storageKeyFor(name) {
  let owner = 'anon';
  try { owner = getUser()?.id ?? 'anon'; } catch { /* ignore */ }
  return `vrm:${owner}:${name}`;
}

function readSaved(name) {
  if (!name) return null;
  try {
    const raw = sessionStorage.getItem(storageKeyFor(name));
    return raw === null ? null : JSON.parse(raw);
  } catch { return null; }
}

function writeSaved(name, value) {
  if (!name) return;
  try { sessionStorage.setItem(storageKeyFor(name), JSON.stringify(value)); } catch { /* storage blocked */ }
}

// Same as useState, but remembered under `name` for this browser tab.
export function usePersistentState(name, initial) {
  const [value, setValue] = useState(() => {
    const saved = readSaved(name);
    return saved === null ? initial : saved;
  });
  useEffect(() => { writeSaved(name, value); }, [name, value]);
  return [value, setValue];
}

const getValue = (item, field) => {
  if (typeof field === 'function') return field(item);
  return String(field).split('.').reduce((value, part) => value?.[part], item);
};

const normalize = (value) => String(value ?? '').trim();

export default function useTableFilters(items, { searchFields = [], facets = [], dateField, persistKey } = {}) {
  const [saved] = useState(() => readSaved(persistKey && `filters:${persistKey}`));
  const [search, setSearch] = useState(saved?.search || '');
  const [selectedFacets, setSelectedFacets] = useState(saved?.facets || {});
  const [fromDate, setFromDate] = useState(saved?.fromDate || '');
  const [toDate, setToDate] = useState(saved?.toDate || '');
  useEffect(() => {
    writeSaved(persistKey && `filters:${persistKey}`, { search, facets: selectedFacets, fromDate, toDate });
  }, [persistKey, search, selectedFacets, fromDate, toDate]);


  const facetOptions = useMemo(() => facets.map((facet) => {
    if (facet.options) return { ...facet, options: facet.options };
    // a facet may supply getValues(item) -> array, so one row can match several filter values
    const values = new Set(
      items
        .flatMap((item) => (facet.getValues ? facet.getValues(item) : [getValue(item, facet.field)]))
        .map(normalize)
        .filter(Boolean)
    );
    return {
      ...facet,
      options: [...values].sort((a, b) => a.localeCompare(b)),
    };
  }), [items, facets]);

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    return items.filter((item) => {
      if (query && !searchFields.some((field) =>
        normalize(getValue(item, field)).toLowerCase().includes(query)
      )) return false;

      if (facets.some((facet) => {
        const selected = selectedFacets[facet.key];
        if (!selected) return false;
        if (facet.getValues) return !facet.getValues(item).map(normalize).includes(selected);
        return normalize(getValue(item, facet.field)) !== selected;
      })) return false;

      if (dateField && (fromDate || toDate)) {
        const dateValue = normalize(getValue(item, dateField));
        // plain dates stay as they are; times are turned into the viewer's local date
        let date = '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) date = dateValue;
        else {
          const parsed = new Date(dateValue);
          if (dateValue && !Number.isNaN(parsed.getTime())) {
            date = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
          }
        }
        if (!date || (fromDate && date < fromDate) || (toDate && date > toDate)) return false;
      }

      return true;
    });
  }, [items, search, searchFields, facets, selectedFacets, dateField, fromDate, toDate]);

  const hasFilters = Boolean(
    search.trim() || fromDate || toDate || Object.values(selectedFacets).some(Boolean)
  );
  const clearFilters = () => {
    setSearch('');
    setSelectedFacets({});
    setFromDate('');
    setToDate('');
  };

  return {
    filteredItems,
    search,
    setSearch,
    facets: facetOptions.map((facet) => ({
      ...facet,
      value: selectedFacets[facet.key] || '',
      onChange: (value) => setSelectedFacets((current) => ({ ...current, [facet.key]: value })),
    })),
    fromDate,
    setFromDate,
    toDate,
    setToDate,
    hasFilters,
    clearFilters,
  };
}