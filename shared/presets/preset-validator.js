/**
 * Validate image output metadata against an examination preset or custom rule set.
 */
export function validateImageAgainstSpec(metadata, spec) {
  if (!spec) {
    return null;
  }

  const checks = [];

  if (spec.width !== undefined && spec.width !== null) {
    const passed = metadata.width === spec.width;
    checks.push({
      rule: 'width',
      passed,
      expected: `${spec.width} px`,
      actual: `${metadata.width} px`,
      message: passed ? 'Width matches exact requirement' : `Expected width ${spec.width} px, got ${metadata.width} px`
    });
  }

  if (spec.height !== undefined && spec.height !== null) {
    const passed = metadata.height === spec.height;
    checks.push({
      rule: 'height',
      passed,
      expected: `${spec.height} px`,
      actual: `${metadata.height} px`,
      message: passed ? 'Height matches exact requirement' : `Expected height ${spec.height} px, got ${metadata.height} px`
    });
  }

  if (Array.isArray(spec.allowedFormats) && spec.allowedFormats.length > 0) {
    const normalized = metadata.format === 'jpg' ? 'jpeg' : metadata.format;
    const passed = spec.allowedFormats.includes(normalized);
    checks.push({
      rule: 'format',
      passed,
      expected: spec.allowedFormats.join(', '),
      actual: normalized,
      message: passed ? 'Format is permitted' : `Format ${normalized} not in [${spec.allowedFormats.join(', ')}]`
    });
  }

  if (spec.minBytes !== undefined && spec.minBytes !== null) {
    const passed = metadata.sizeBytes >= spec.minBytes;
    checks.push({
      rule: 'minBytes',
      passed,
      expected: `>= ${spec.minBytes} bytes`,
      actual: `${metadata.sizeBytes} bytes`,
      message: passed
        ? 'File size meets minimum threshold'
        : `File size ${metadata.sizeBytes} bytes is below minimum ${spec.minBytes} bytes`
    });
  }

  if (spec.maxBytes !== undefined && spec.maxBytes !== null) {
    const passed = metadata.sizeBytes <= spec.maxBytes;
    checks.push({
      rule: 'maxBytes',
      passed,
      expected: `<= ${spec.maxBytes} bytes`,
      actual: `${metadata.sizeBytes} bytes`,
      message: passed
        ? 'File size within maximum limit'
        : `File size ${metadata.sizeBytes} bytes exceeds maximum ${spec.maxBytes} bytes`
    });
  }

  if (spec.dpi !== undefined && spec.dpi !== null) {
    const actualDpi = metadata.density ?? null;
    const passed = actualDpi !== null && actualDpi >= spec.dpi;
    checks.push({
      rule: 'dpi',
      passed,
      expected: `>= ${spec.dpi} DPI`,
      actual: actualDpi !== null ? `${actualDpi} DPI` : 'unset',
      message: passed ? 'DPI metadata satisfies requirement' : `Expected >= ${spec.dpi} DPI, got ${actualDpi ?? 'unset'}`
    });
  }

  return {
    presetId: spec.id ?? 'custom',
    presetVersion: spec.version ?? null,
    verificationStatus: spec.verificationStatus ?? 'custom',
    valid: checks.every((c) => c.passed),
    checks
  };
}

