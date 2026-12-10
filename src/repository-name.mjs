function matchesFor(input, fullNames) {
  if (typeof input !== 'string' || !input.trim()) return [];
  const name = input.trim().toLowerCase();
  if (name.includes('/')) return fullNames.filter(full => full.toLowerCase() === name);

  const basename = full => full.slice(full.lastIndexOf('/') + 1).toLowerCase();
  const exact = fullNames.filter(full => basename(full) === name);
  if (exact.length) return exact;

  const compact = value => value.replace(/[-_ ]/g, '');
  const key = compact(name);
  return key ? fullNames.filter(full => compact(basename(full)) === key) : [];
}

export function resolveRepositoryName(input, fullNames) {
  const matches = matchesFor(input, fullNames);
  if (matches.length > 1) throw new Error('Choose the full repository name: ' + matches.join(', ') + '.');
  return matches[0];
}

// A grouping saved before GitHub setup can still be a short name. It provides
// evidence for one project only when the owner's current selection is unambiguous.
export function projectLabelMatches(label, project, fullNames) {
  if (!label || !project) return false;
  if (label.trim().toLowerCase() === project.trim().toLowerCase()) return true;
  const matches = matchesFor(label, fullNames);
  return matches.length === 1 && matches[0].toLowerCase() === project.trim().toLowerCase();
}
