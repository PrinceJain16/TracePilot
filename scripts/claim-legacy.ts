import { connectDatabase } from '../apps/api/src/database.js';
import { migrate } from '../apps/api/src/migrations.js';
import { id,now } from '../apps/api/src/platform.js';
const [email,workspace]=process.argv.slice(2);
if (!email || !workspace) throw new Error('Usage: npm run legacy:claim -- owner-email workspace-id');
const db=await connectDatabase(process.env.DATABASE_URL,process.env.TRACEPILOT_DB || 'data/tracepilot.sqlite');
try {
  await migrate(db);
  const count=await db.transaction(async c=>{
    const owner=(await c.query("SELECT u.id FROM users u JOIN members m ON m.user_id=u.id WHERE u.email=? AND m.workspace_id=? AND m.role='Owner'",[email.toLowerCase(),workspace]))[0];
    if (!owner) throw new Error('Workspace owner not found');
    const projects=await c.query('SELECT id FROM projects WHERE id NOT IN (SELECT project_id FROM project_workspaces)');
    for (const p of projects) {
      await c.query('INSERT INTO project_workspaces VALUES (?,?)',[p.id,workspace]);
      await c.query('INSERT INTO audit_logs VALUES (?,?,?,?,?,?)',[id(),workspace,owner.id,'project.legacy.claimed',p.id,now()]);
    }
    return projects.length;
  });
  console.log('Assigned '+count+' unowned legacy projects to '+workspace);
} finally {await db.close();}
