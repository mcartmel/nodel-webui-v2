const countFormatter = new Intl.NumberFormat();

/** Locale-aware count presentation shared by Discovery and its startup queue. */
export const formatDiscoveryCount = (value: number): string => countFormatter.format(Math.max(0, value));
