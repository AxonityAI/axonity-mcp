import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ROUTE_SHAPES } from '../src/generated/routeShapes.js';
import { TOKEN_ROUTE_CLASSES } from '../src/generated/tokenRouteClasses.js';

const schema = JSON.parse(readFileSync(new URL('./fixtures/openapi.snapshot.json', import.meta.url), 'utf8'));
const backend = JSON.parse(readFileSync(new URL('./fixtures/backend-contract.snapshot.json', import.meta.url), 'utf8'));

it('3525-AC1 pins the asynchronous start and exact PR identity, including the terminal result', () => {
 const start = schema.paths['/api/v1/config/branches/merge'].post;
 expect(start.responses['202'].content['application/json'].schema.$ref).toBe('#/components/schemas/MergeJobResponse');
 expect(start.responses['200']).toBeUndefined();
 expect(schema.components.schemas.MergeBranchRequest.required).toEqual(expect.arrayContaining(['fullName', 'pullRequestNumber', 'branch', 'into']));
 const status = schema.paths['/api/v1/config/branches/merges/{job_id}'].get;
 expect(status.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/MergeJobResponse');
 expect(schema.components.schemas.MergeJobResponse.properties.response.anyOf).toContainEqual({ $ref: '#/components/schemas/MergeBranchResponse' });
 expect(schema.components.schemas.MergeBranchResponse.properties.status.enum).toEqual(['merged', 'refused', 'already_merged', 'already_closed']);
});

it('3525-AC3 pins both admin-person-only routes and backend-generated hashes', () => {
 for (const route of ['POST /api/v1/config/branches/merge', 'GET /api/v1/config/branches/merges/{job_id}']) {
  expect(TOKEN_ROUTE_CLASSES[route].class).toBe('dicht');
  expect(ROUTE_SHAPES[route]).toBe(backend.routeShapes[route]);
 }
});
