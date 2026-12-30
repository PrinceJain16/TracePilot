import { id, now } from './platform.js';
import type { Row } from './database.js';
type Attr={key:string;value:{stringValue?:string;intValue?:string|number;doubleValue?:number;boolValue?:boolean}};
function attrs(items:Attr[]=[]):Record<string,unknown> {
  return Object.fromEntries(items.map(a=>[a.key,Object.values(a.value || {})[0] ?? '']));
}
function stamp(n:unknown) {
  try {return new Date(Number(BigInt(String(n))/1000000n)).toISOString();} catch {return now();}
}
function millis(n:unknown) {
  try {return Number(BigInt(String(n))/1000n)/1000;} catch {return 0;}
}
export function decodeOtlp(project:string,signal:string,body:Row):Row[] {
  const resources=body[signal==='traces'?'resourceSpans':signal==='logs'?'resourceLogs':'resourceMetrics'] || [];
  if (!Array.isArray(resources) || resources.length>1000) throw new Error('Invalid OTLP resources');
  const out:Row[]=[];
  for (const resource of resources) {
    const metadata=attrs(resource.resource?.attributes);
    const base={project_id:project,service:String(metadata['service.name'] || 'unknown'),environment:String(metadata['deployment.environment.name'] || metadata['deployment.environment'] || 'development'),demo:0};
    const scopes=resource[signal==='traces'?'scopeSpans':signal==='logs'?'scopeLogs':'scopeMetrics'] || [];
    if (!Array.isArray(scopes) || scopes.length>1000) throw new Error('Invalid OTLP scopes');
    for (const scope of scopes) {
      const records=signal==='traces'?scope.spans:signal==='logs'?scope.logRecords:scope.metrics;
      if (records!==undefined && (!Array.isArray(records) || records.length>1000)) throw new Error('Invalid OTLP records');
      if (signal==='traces') for (const span of scope.spans || []) {
        const duration=Math.max(0,millis(span.endTimeUnixNano)-millis(span.startTimeUnixNano));
        if (out.length>=1000) throw new Error('OTLP batch exceeds 1000 records');
        out.push({...base,id:id(),kind:'trace',message:String(span.status?.message || span.name || 'Span'),duration_ms:duration,
          status:(Number(span.status?.code)===2 || span.status?.code==='STATUS_CODE_ERROR')?'error':'ok',timestamp:stamp(span.startTimeUnixNano),
          details:JSON.stringify({trace_id:span.traceId,span_id:span.spanId,parent_span_id:span.parentSpanId,span_kind:span.kind,attributes:attrs(span.attributes)})});
      }
      if (signal==='logs') for (const log of scope.logRecords || []) {
        const body=log.body || {};
        if (out.length>=1000) throw new Error('OTLP batch exceeds 1000 records');
        out.push({...base,id:id(),kind:'log',message:String(body.stringValue || log.severityText || 'Log'),duration_ms:0,
          status:Number(log.severityNumber)>=17?'error':'ok',timestamp:stamp(log.timeUnixNano || log.observedTimeUnixNano),
          details:JSON.stringify({trace_id:log.traceId,span_id:log.spanId,severity:log.severityNumber>=17?'error':log.severityNumber>=13?'warn':log.severityNumber>=9?'info':'debug',severity_text:log.severityText,attributes:attrs(log.attributes)})});
      }
      if (signal==='metrics') for (const metric of scope.metrics || []) {
        const points=metric.gauge?.dataPoints || metric.sum?.dataPoints || metric.histogram?.dataPoints || [];
        if (!Array.isArray(points) || points.length+out.length>1000) throw new Error('Invalid OTLP metric points');
        for (const point of points) out.push({...base,id:id(),kind:'metric',message:String(metric.name || 'Metric'),
          duration_ms:0,status:'ok',timestamp:stamp(point.timeUnixNano),
          details:JSON.stringify({value:point.asDouble ?? point.asInt ?? point.sum,count:point.count,unit:metric.unit,attributes:attrs(point.attributes)})});
      }
      if (out.length>1000) throw new Error('OTLP batch exceeds 1000 records');
    }
  }
  return out;
}
