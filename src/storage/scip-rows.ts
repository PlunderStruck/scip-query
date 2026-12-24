/**
 * Clean up the raw doc/signature string from the SCIP index. Strips fenced
 * code-block markers and the parenthesized kind prefixes (`(method)`,
 * `(property)`, etc.) that some SCIP indexers prepend.
 */
const SIGNATURE_LIMIT = 300;

/** The declaration as the compiler prints it, on one line and cut to a readable length. */
export function declaredSignature(documentation: string | null): string | null {
  const signature = cleanSignature(extractSignature(documentation));
  return signature && signature.length > SIGNATURE_LIMIT ? `${signature.slice(0, SIGNATURE_LIMIT)}…` : signature;
}

function cleanSignature(sig: string | null): string | null {
  if (!sig || !sig.trim()) return null;
  return (
    sig
      .replace(/^```\w*\s*/, '')
      .replace(/\s*```$/, '')
      .replace(/^\(method\)\s*/, '')
      .replace(/^\(property\)\s*/, '')
      .replace(/^\(function\)\s*/, '')
      .replace(/^\(class\)\s*/, '')
      .replace(/^\(interface\)\s*/, '')
      .replace(/^\(enum\)\s*/, '')
      .replace(/^\(type alias\)\s*/, '')
      .replace(/^\(const\)\s*/, '')
      .replace(/^\(var\)\s*/, '')
      .trim() || null
  );
}

/**
 * SCIP indexers store `documentation` as "docstring|signature" (pipe-delimited).
 * `extractSignature` pulls the signature half; newlines are flattened to spaces
 * so downstream one-liner rendering works. If the pipe is absent the whole
 * `documentation` string is treated as signature.
 */
function extractSignature(doc: string | null): string | null {
  if (!doc) return null;
  const fenced = extractFirstFencedBlock(doc);
  if (fenced) return fenced.replace(/\n/g, ' ');
  const pipeIdx = doc.indexOf('|');
  if (pipeIdx === -1) return doc.replace(/\n/g, ' ');
  const signatureHalf = doc.slice(pipeIdx + 1);
  return (extractFirstFencedBlock(signatureHalf) ?? signatureHalf).replace(/\n/g, ' ');
}

function extractFirstFencedBlock(doc: string): string | null {
  const match = /^```(?:\w+)?\s*\n?([\s\S]*?)\n?```/.exec(doc.trimStart());
  return match?.[1]?.trim() || null;
}
