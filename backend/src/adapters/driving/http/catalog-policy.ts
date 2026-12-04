import { NotFoundException } from '@nestjs/common';
import type { CatalogQuery } from '../../../domain/ports/driven/catalog-query.port.js';
import type { AttributionCatalog } from '../../../domain/use-cases/attribution.js';
import { sloConfig, sloPolicy } from '../../../config/config.loader.js';

/** Effective objective: database override > YAML > seeded default. Read per request. */
export async function resolveSloPolicy(
  catalog: CatalogQuery,
  service: string | undefined,
) {
  const config = sloConfig();
  const id = service?.trim() || config.measurementPoint;
  const entry = (await catalog.services()).find((s) => s.id === id);
  if (!entry) throw new NotFoundException('Unknown service');
  const objective =
    entry.target_override ?? config.services[id] ?? entry.initial_target;
  return sloPolicy(id, Number(objective), entry.on_edge_path);
}

export async function attributionCatalog(
  catalog: CatalogQuery,
): Promise<AttributionCatalog> {
  const [services, objects] = await Promise.all([
    catalog.services(),
    catalog.controlPlaneObjects(),
  ]);
  return {
    services: new Map(
      services.map((s) => [s.id, { team: s.team, onEdgePath: s.on_edge_path }]),
    ),
    objects: Object.fromEntries(objects.map((o) => [o.id, o.service])),
  };
}
