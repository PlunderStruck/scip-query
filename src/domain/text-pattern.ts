/** A pattern that matches exactly this text. */
export const escapeRegExp = (text: string): string => text.replace(/[.+?*^${}()|[\]\\]/g, '\\$&');
