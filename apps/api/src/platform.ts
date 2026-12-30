import { randomUUID, randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Database, Queryable } from './database.js';

export const now = () => new Date().toISOString();
export const id = () => randomUUID();
export const digest = (value:string) => createHash('sha256').update(value).digest('hex');
export const roles = ['Owner','Admin','Developer','Viewer'] as const;
export type Role = typeof roles[number];
export class HttpError extends Error {
  constructor(public status:number, message:string) {super(message);}
}
export class Platform {
  private secret: string;
  constructor(public db:Database, secret = process.env.JWT_SECRET) {
    if (secret && secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
    if (db.kind==='postgres' && !secret) throw new Error('JWT_SECRET is required with PostgreSQL');
    if (process.env.NODE_ENV === 'production' && (!secret || secret.length < 32)) throw new Error('JWT_SECRET must contain at least 32 characters');
    if (!secret && db.kind==='sqlite' && process.env.NODE_ENV!=='test') {
      const file=process.env.TRACEPILOT_KEY_FILE || 'data/.development-key';
      mkdirSync(dirname(file),{recursive:true});
      try {writeFileSync(file,randomBytes(48).toString('hex'),{flag:'wx',mode:0o600});}
      catch(e) {if ((e as NodeJS.ErrnoException).code!=='EEXIST') throw e;}
      secret=readFileSync(file,'utf8').trim();
    }
    this.secret = secret || randomBytes(48).toString('hex');
  }
  async audit(c:Queryable, workspace:string, user:string|null, action:string, resource:string) {
    await c.query('INSERT INTO audit_logs VALUES (?,?,?,?,?,?)',[id(),workspace,user,action,resource,now()]);
  }
  async register(email:string,password:string,name:string) {
    const hash = await bcrypt.hash(password,12);
    return this.db.transaction(async c => {
      if ((await c.query('SELECT id FROM users WHERE email=?',[email])).length) throw new HttpError(409,'Email already registered');
      const user = id(), workspace = id(), at = now();
      await c.query('INSERT INTO users VALUES (?,?,?,?)',[user,email,hash,at]);
      await c.query('INSERT INTO workspaces VALUES (?,?,?)',[workspace,name,at]);
      await c.query('INSERT INTO members VALUES (?,?,?)',[workspace,user,'Owner']);
      await this.audit(c,workspace,user,'workspace.created',workspace);
      return {id:user,email};
    });
  }
  async login(email:string,password:string) {
    const user = (await this.db.query('SELECT * FROM users WHERE email=?',[email]))[0];
    if (!user || !await bcrypt.compare(password,user.password_hash)) throw new HttpError(401,'Invalid email or password');
    return {id:user.id as string,email:user.email as string};
  }
  async session(user:string) {
    const refresh = randomBytes(48).toString('base64url');
    await this.db.query('INSERT INTO refresh_sessions VALUES (?,?,?,?)',[id(),user,digest(refresh),new Date(Date.now()+7*86400000).toISOString()]);
    return {refresh,access:this.access(user)};
  }
  private access(user:string) {return jwt.sign({},this.secret,{subject:user,issuer:'tracepilot',audience:'tracepilot-api',algorithm:'HS256',expiresIn:'15m'});}
  verify(token:string) {
    try {
      const payload = jwt.verify(token,this.secret,{issuer:'tracepilot',audience:'tracepilot-api',algorithms:['HS256']});
      if (typeof payload === 'string' || !payload.sub) throw new Error();
      return payload.sub;
    } catch {throw new HttpError(401,'Session expired');}
  }
  async rotate(token:string) {
    const refresh = randomBytes(48).toString('base64url');
    const rows = await this.db.query('UPDATE refresh_sessions SET token_hash=?, expires_at=? WHERE token_hash=? AND expires_at>? RETURNING user_id',
      [digest(refresh),new Date(Date.now()+7*86400000).toISOString(),digest(token),now()]);
    if (!rows.length) throw new HttpError(401,'Session expired');
    return {refresh,access:this.access(rows[0].user_id)};
  }
  async logout(token:string) {await this.db.query('DELETE FROM refresh_sessions WHERE token_hash=?',[digest(token)]);}
  async workspaceRole(user:string, workspace:string):Promise<Role> {
    const row = (await this.db.query('SELECT role FROM members WHERE user_id=? AND workspace_id=?',[user,workspace]))[0];
    if (!row) throw new HttpError(404,'Workspace not found');
    return row.role;
  }
  async projectAccess(user:string, project:string):Promise<{workspace:string;role:Role}> {
    const row = (await this.db.query('SELECT w.workspace_id, m.role FROM project_workspaces w JOIN members m ON m.workspace_id=w.workspace_id WHERE w.project_id=? AND m.user_id=?',[project,user]))[0];
    if (!row) throw new HttpError(404,'Project not found');
    let role = row.role as Role;
    const policy=(await this.db.query('SELECT restricted FROM project_policies WHERE project_id=?',[project]))[0];
    if (policy?.restricted && !['Owner','Admin'].includes(role)) {
      const restrictions = await this.db.query('SELECT user_id,role FROM project_members WHERE project_id=?',[project]);
      const member = restrictions.find(r=>r.user_id===user);
      if (!member) throw new HttpError(404,'Project not found');
      role = member.role;
    }
    return {workspace:row.workspace_id,role};
  }
  require(role:Role, minimum:'write'|'admin'|'owner') {
    if (minimum==='write' && role!=='Viewer') return;
    if (minimum==='admin' && ['Owner','Admin'].includes(role)) return;
    if (minimum==='owner' && role==='Owner') return;
    throw new HttpError(403,'Insufficient permissions');
  }
  encrypt(value:string) {
    const iv=randomBytes(12), key=createHash('sha256').update(this.secret).digest();
    const cipher=createCipheriv('aes-256-gcm',key,iv);
    const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
  }
  decrypt(value:string) {
    const bytes=Buffer.from(value,'base64'), key=createHash('sha256').update(this.secret).digest();
    const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    cipher.setAuthTag(bytes.subarray(12,28));
    return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8');
  }
}
