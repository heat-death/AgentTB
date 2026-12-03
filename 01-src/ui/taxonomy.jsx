import { createContext, useContext } from 'react';
import { catalogTaxonomy } from '../shared/catalog.mjs';

export const TaxonomyContext = createContext(catalogTaxonomy());
export const useTaxonomy = () => useContext(TaxonomyContext);
