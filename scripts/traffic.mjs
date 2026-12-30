const count = Number(process.argv[2] || 20);
const scenario = process.argv[3] || 'normal';
if (!['normal','database','error','slow','deploy'].includes(scenario)) throw new Error('Unknown scenario');
for (let i = 0; i < count; i++) {
  const response = await fetch('http://127.0.0.1:3002/products?scenario='+scenario);
  if (!response.ok && !['database','error'].includes(scenario)) throw new Error('Sample request failed: ' + response.status);
}
console.log('Sent ' + count + ' requests to the sample service.');
