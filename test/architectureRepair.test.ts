import { it, expect } from 'vitest';
import { registerArchitectureCheckTools } from '../src/tools/architectureCheck.js';
const A='11111111-1111-4111-8111-111111111111', W='22222222-2222-4222-8222-222222222222';
async function probe(mode: string) {
 let handler: any, pages=0;
 const server={tool: (_n: any,_d: any,_s: any,h: any)=>{handler=h}};
 const client={get:async(path: string)=>{
  if(path===`/api/v1/agents/${A}`) return {id:A,toolIds:mode==='pages'?['table-tool']:(mode==='default'||mode==='none')?['step-function']:[],toolboxIds:mode==='box'?['box']:[]};
  if(path.endsWith('/skills-v2')) return {skills:[]}; if(path.endsWith('/policies')) return {policies:[]}; if(path.endsWith('/reference-docs')) return {references:[]}; if(path.endsWith('/knowledge-choices')) return {choices:{}};
  if(path===`/api/v1/workflows/${W}`) return {document:{steps:{all:[{id:'s1',name:'Write',contract:{owners:[{type:'agent',id:A}],tools:(mode==='default'||mode==='none')?{mode:mode==='none'?'none':'all'}:{mode:'custom',toolIds:['step-function']}}},{id:'s2',name:'Next'}],edges:[{from:'s1',to:'s2'}]}}};
  if(path==='/api/v1/toolboxes/box/versions/published') return {document:{toolIds:['step-function']}};
  if(path==='/api/v1/tools/step-function') return {name:'Test function',type:'function'};
  if(path==='/api/v1/tools/table-tool') return {type:'table',implementation:{tableId:'tb'}};
  if(path==='/api/v1/data-tables/tb') return {name:'Offers'};
  if(path.endsWith('/reaches')) {pages++; return {items:[{reads:pages===201}],nextCursor:pages<201?String(pages):null};} throw new Error(path);
 }};
 registerArchitectureCheckTools(server as any,client as any);
 const out=JSON.parse((await handler({agentId:A,workflowId:W})).content[0].text); return {out,pages};
}
it('175-AC6 toolbox published tools and AC3 names',async()=>{const {out}=await probe('box'); expect(out.material.code.elements[0].id).toBe('step-function'); expect(out.findings.some((f:any)=>f.rule==='test_name' && f.id==='step-function')).toBe(true)});
it('175-AC3 reads every reaches page',async()=>{const {out,pages}=await probe('pages'); expect(pages).toBe(201); expect(out.findings.some((f:any)=>f.rule==='table_not_read')).toBe(false)});
it('175-AC6 inherited tools include step and outcome',async()=>{const {out}=await probe('default'); expect(out.material.code.elements[0].usedBy.map((s:any)=>s.stepId)).toEqual(['s1']); expect(out.material.code.elements[0].outcomeGoesTo.map((s:any)=>s.stepId)).toEqual(['s2'])});

it('175-AC6 inherited tools with mode none retain the outgoing connection',async()=>{const {out}=await probe('none'); expect(out.material.code.elements[0].usedBy.map((s:any)=>s.stepId)).toEqual(['s1']); expect(out.material.code.elements[0].outcomeGoesTo.map((s:any)=>s.stepId)).toEqual(['s2'])});
