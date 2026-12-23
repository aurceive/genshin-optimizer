/** A target value in the user's locale, without noise in its decimals. */
export const formatValue = (value: number) =>
  value.toLocaleString(undefined, {
    maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 4,
  })
