import type { Motion } from './src/lib/supabase';

export type CatalogMotion = Motion & {
  skill_keys: string[];
  interest_tags: string[];
  stakeholders: string[];
};

export const motionCatalog: CatalogMotion[];
