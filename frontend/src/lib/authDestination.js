export function safeAuthDestination(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null
  // URL parsers can treat backslashes as separators and strip tabs or newlines.
  if (/[\\\s]/.test(value)) return null
  return value
}
