export type TrafficSource='application'|'sample'|'all';
export function TrafficSourceSelect({value,onChange}:{value:TrafficSource;onChange:(s:TrafficSource)=>void}) {
  return <select aria-label="Traffic source" value={value} onChange={e=>onChange(e.target.value as TrafficSource)}>
    <option value="application">Application traffic</option>
    <option value="sample">Sample traffic</option>
    <option value="all">All traffic</option>
  </select>;
}
