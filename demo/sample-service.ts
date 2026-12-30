import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { SimpleSpanProcessor, type SpanExporter } from '@opentelemetry/sdk-trace-base';
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { acquireConnection } from './fixtures/pool.mjs';

const api = process.env.TRACEPILOT_URL || 'http://127.0.0.1:3001/api';
const project = process.env.TRACEPILOT_PROJECT_ID;
const key = process.env.TRACEPILOT_API_KEY;
if (!project || !key) throw new Error('Set TRACEPILOT_PROJECT_ID and TRACEPILOT_API_KEY');
const endpoint = api + '/projects/' + project + '/samples';
async function record(sample: Record<string, unknown>) {
  const response = await fetch(endpoint, {method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({...sample,source:"sample"})});
  if (!response.ok) throw new Error('Telemetry delivery failed: ' + response.status);
}
const exporter: SpanExporter = {
  export(spans, callback) {
    Promise.all(spans.map(span => record({
      service:'sample-store', environment:'development', kind:'trace',
      message:span.status.code===SpanStatusCode.ERROR?(span.status.message || span.name):span.name,
      status:span.status.code===SpanStatusCode.ERROR?'error':'ok', duration_ms:span.duration[0] * 1000 + span.duration[1] / 1e6,
      timestamp:new Date(span.startTime[0] * 1000 + span.startTime[1] / 1e6).toISOString(),
      details: { operation_name:span.name, trace_id:span.spanContext().traceId, span_id:span.spanContext().spanId,
        exception_type:span.status.code===SpanStatusCode.ERROR?(span.status.message?.includes('connection')?'ConnectionTimeout':'CatalogError'):undefined,
        parent_span_id:span.parentSpanContext?.spanId, attributes:span.attributes }
    }))).then(() => callback({code:0}), error => callback({code:1,error}));
  },
  async shutdown() {}
};
const provider = new NodeTracerProvider({spanProcessors:[new SimpleSpanProcessor(exporter)]});
provider.register();
const tracer = trace.getTracer('tracepilot-sample');
const server = createServer(async (req,res) => {
  const url=new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/products') { res.writeHead(404); res.end(); return; }
  const scenario=url.searchParams.get('scenario') || 'normal';
  await tracer.startActiveSpan('GET /products', {kind:SpanKind.SERVER}, async span => {
    try {
      const products = await tracer.startActiveSpan('Read catalog', async child => {
        try {
          if (scenario==='database') acquireConnection(1);
          if (scenario==='error') throw new Error('Unexpected catalog response');
          await delay(scenario==='slow'?1200:20 + Math.round(Math.random()*45));
          return [{id:'p1',name:'Notebook'}, {id:'p2',name:'Pen'}];
        } catch(e) {
          child.setStatus({code:SpanStatusCode.ERROR,message:String(e)});
          throw e;
        } finally {child.end();}
      });
      if (scenario==='deploy') await record({service:'sample-store',environment:'development',kind:'deployment',
        message:'Sample deployment',duration_ms:0,status:'ok',details:{commit_sha:'local-demo',branch:'development'}});
      await record({service:'sample-store',environment:'development',kind:'metric',message:'catalog.items',
        duration_ms:0,status:'ok',details:{value:products.length,unit:'items'}});
      await record({service:'sample-store',environment:'development',kind:'log',message:'Catalog requested',duration_ms:0,status:'ok',
        details:{trace_id:span.spanContext().traceId,span_id:span.spanContext().spanId}});
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify(products));
    } catch (error) {
      if (!['database','error'].includes(scenario)) console.error(error);
      const message=error instanceof Error?error.message:String(error);
      span.setStatus({code:SpanStatusCode.ERROR,message});
      await record({service:'sample-store',environment:'development',kind:'log',message,
        duration_ms:0,status:'error',details:{trace_id:span.spanContext().traceId,exception_type:message.includes('connection')?'ConnectionTimeout':'CatalogError'}});
      res.writeHead(500); res.end('Request failed');
    } finally { span.end(); }
  });
});
server.listen(3002, '127.0.0.1', () => console.log('Sample service http://127.0.0.1:3002/products'));
process.on('SIGINT', () => { server.close(); void provider.shutdown(); });
