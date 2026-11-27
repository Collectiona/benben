'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseArgs}=require('../tool_registry');
const {validateDefinition}=require('../plugin_loader');
const schema={type:'object',properties:{n:{type:'integer'},flag:{type:'boolean'},ratio:{type:'number'}},required:['n','flag','ratio'],additionalProperties:false};
const spec={type:'function',function:{name:'typed_demo',description:'Demo',parameters:schema}};
const parse=a=>parseArgs({function:{arguments:JSON.stringify(a)}},schema);
test('typed plugin supports bounded primitive types',()=>{validateDefinition(spec,()=>{},true);const a={n:3,flag:false,ratio:0.25};assert.deepEqual(parse(a),a);});
test('typed plugin rejects wrong types and missing or extra arguments',()=>{for(const a of [{n:3.1,flag:false,ratio:1},{n:3,flag:'false',ratio:1},{n:3,flag:false},{n:3,flag:false,ratio:1,extra:1},{n:1e20,flag:false,ratio:1}])assert.equal(parse(a),null);});
test('nested objects and bounded arrays are validated recursively',()=>{
 const s={type:'object',additionalProperties:false,required:['items'],properties:{items:{type:'array',maxItems:2,minItems:1,items:{type:'object',additionalProperties:false,required:['n'],properties:{n:{type:'integer'}}}}}};
 validateDefinition({type:'function',function:{name:'nested_demo',description:'Demo',parameters:s}},()=>{},true);
 const check=a=>parseArgs({function:{arguments:JSON.stringify(a)}},s);
 assert.deepEqual(check({items:[{n:2}]}),{items:[{n:2}]});
 for(const a of [{items:[]},{items:[{n:'2'}]},{items:[{n:2,extra:true}]},{items:[{n:1},{n:2},{n:3}]},{items:[{}]}]) assert.equal(check(a),null);
});
