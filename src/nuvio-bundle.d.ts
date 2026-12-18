export const PROVIDER_ORDER: string[];
export function getNuvioStreams(
  provider: string,
  contentId: string,
  season: number | null,
  episode: number
): Promise<Array<Record<string, any>>>;
