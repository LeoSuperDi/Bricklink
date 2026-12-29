// Version numbers people can read: 1.2, 1.3 … 1.9, 2.0. (Inside the app package it's 1.2.0, which the Mac tools need.)
const split = (v) => String(v).replace(/^v/, '').split('.').map(Number);

/** Is version a newer than b? 1.2 and 1.2.0 are the same. */
export function newer(a, b) {
  const pa = split(a); const pb = split(b);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

/** 1.2.0 is shown as 1.2. */
export const short = (v) => String(v).replace(/^v/, '').replace(/^(\d+\.\d+)\.0$/, '$1');

/** The version after this one. The old long ones (1.1.22) go on to 1.2. */
export function next(v) {
  if (!/^v?\d+\.\d+(\.\d+)?$/.test(String(v))) throw new Error(`Not a version: ${v}`);
  const [major, minor] = split(v);
  return minor >= 9 ? `${major + 1}.0` : `${major}.${minor + 1}`;
}
