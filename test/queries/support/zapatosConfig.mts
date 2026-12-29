import type { Config } from 'zapatos/generate';

const postgisTables = ['geography_columns', 'geometry_columns', 'raster_columns', 'raster_overviews', 'spatial_ref_sys'];

export const zapatosConfig: Config = {
  schemas: {
    public: { include: '*', exclude: postgisTables },
    extra: { include: '*', exclude: [] },
    UK: { include: '*', exclude: [] },
    US: { include: '*', exclude: [] },
    'my-schema': { include: '*', exclude: [] },
    empty: { include: '*', exclude: [] },
  },
  columnOptions: {
    dimensions: { metres: { insert: 'excluded', update: 'excluded' } },
    'UK.constituencies': { updatedAt: { insert: 'excluded', update: 'excluded' } },
  },
};
