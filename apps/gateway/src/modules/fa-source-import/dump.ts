/**
 * 读线上 FA 库导出的备份，取出要导入的几张表。
 *
 * 认两种：
 * 1. 纯 SQL 文本（pg_dump 的 -Fp 格式、或从 Supabase 面板导出的 .sql）。直接解析。
 * 2. PostgreSQL 自定义格式（pg_dump -Fc，文件头是 PGDMP）。交给本机的 pg_restore 转成 SQL 再读；
 *    本机没有 pg_restore 时如实报错，不自己猜二进制。
 *
 * 只取表数据。数据两种写法都收：COPY 一块一块的文本，和一行一条的 INSERT。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface DumpTable {
  /** 不带 schema 的表名。 */
  name: string
  columns: string[]
  /** 每行按下标排好的一行文字；空值是 null。 */
  rows: unknown[][]
}

export interface DumpContents {
  tables: Map<string, DumpTable>
  /** 看到了、但解不出数据的表。 */
  skipped: string[]
}

const PG_RESTORE_CANDIDATES = [
  'pg_restore',
  '/opt/homebrew/opt/postgresql@18/bin/pg_restore',
  '/opt/homebrew/opt/postgresql@17/bin/pg_restore',
  '/opt/homebrew/opt/postgresql@16/bin/pg_restore',
  '/usr/local/opt/postgresql@18/bin/pg_restore',
  '/usr/local/opt/postgresql@17/bin/pg_restore',
  '/usr/local/opt/postgresql@16/bin/pg_restore',
  '/Applications/Postgres.app/Contents/Versions/latest/bin/pg_restore',
  '/Library/PostgreSQL/17/bin/pg_restore',
]

/** 本机能找到的 pg_restore。只看已知位置，PATH 上的版本可能比备份旧。 */
export function findPgRestore(): string | null {
  return PG_RESTORE_CANDIDATES.find((candidate) => candidate.includes('/') && existsSync(candidate)) ?? null
}

/** 这个 pg_restore 能不能读这个备份：先用 -l 看一遍。 */
async function canRead(tool: string, file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(tool, ['-l', file], { stdio: ['ignore', 'ignore', 'ignore'] })
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}

/** 解一行 COPY 文本：\t 分列，\N 是空值，反斜杠转义。 */
export function copyRow(line: string): unknown[] {
  const fields: string[] = []
  let field = ''
  let escaped = false
  for (const char of line) {
    if (escaped) {
      if (char === 'n') field += '\n'
      else if (char === 't') field += '\t'
      else if (char === 'r') field += '\r'
      else if (char === 'b') field += '\b'
      else if (char === 'f') field += '\f'
      else if (char === 'v') field += '\v'
      else field += char
      escaped = false
      continue
    }
    if (char === '\\') { escaped = true; continue }
    if (char === '\t') { fields.push(field); field = ''; continue }
    field += char
  }
  fields.push(field)
  return fields.map((value) => (value === '\\N' ? null : value))
}

const COPY_HEAD = /^COPY\s+(?:[A-Za-z_][\w$]*\.)?([A-Za-z_][\w$]*)\s*\(([^)]*)\)\s+FROM\s+stdin\s*;/iu
const INSERT_HEAD = /^\s*INSERT\s+INTO\s+(?:[A-Za-z_][\w$]*\.)?([A-Za-z_][\w$]*)\s*(?:\(([^)]*)\))?\s+VALUES/iu

const columnList = (text: string): string[] => text.split(',').map((name) => name.trim().replace(/^"|"$/gu, ''))

/** 解一个 INSERT 语句 VALUES 后面的部分：字符串、数字、null、数组、JSON 都能认。 */
export function insertRows(statement: string): unknown[][] | null {
  const head = /^\s*INSERT\s+INTO\s+[^]*?\s+VALUES\s/iu.exec(statement)
  if (!head) return null
  const body = statement.slice(head[0].length)
  let index = 0
  const rows: unknown[][] = []
  const skipSpace = (): void => { while (index < body.length && /\s/u.test(body[index]!)) index += 1 }
  const readString = (): string => {
    let value = ''
    index += 1
    while (index < body.length) {
      const char = body[index]!
      if (char === "'" && body[index + 1] === "'") { value += "'"; index += 2; continue }
      if (char === "'") { index += 1; return value }
      value += char
      index += 1
    }
    return value
  }
  const readValue = (): unknown => {
    skipSpace()
    const char = body[index]
    if (char === "'") return readString()
    if (char === '{') return readArray()
    if (char === '[') {
      // JSON 的数组或对象；引号里的逗号不能切。
      const start = index
      let depth = 0
      let quote: string | null = null
      for (; index < body.length; index += 1) {
        const c = body[index]!
        if (quote) { if (c === quote && body[index + 1] !== quote) quote = null; else if (c === quote) index += 1; continue }
        if (c === '"') { quote = c; continue }
        if (c === '[' || c === '{') depth += 1
        else if (c === ']' || c === '}') { depth -= 1; if (depth === 0) { index += 1; break } }
      }
      try { return JSON.parse(body.slice(start, index)) as unknown } catch { return body.slice(start, index) }
    }
    let token = ''
    while (index < body.length && !/[,\s)]/u.test(body[index]!)) { token += body[index]!; index += 1 }
    if (/^null$/iu.test(token)) return null
    if (/^-?\d+(\.\d+)?$/u.test(token)) return Number(token)
    if (/^true$/iu.test(token)) return true
    if (/^false$/iu.test(token)) return false
    return token
  }
  const readArray = (): unknown[] => {
    const values: unknown[] = []
    index += 1
    skipSpace()
    if (body[index] === '}') { index += 1; return values }
    for (;;) {
      values.push(readValue())
      skipSpace()
      if (body[index] === ',') { index += 1; continue }
      if (body[index] === '}') { index += 1; return values }
      break
    }
    return values
  }
  for (;;) {
    skipSpace()
    if (body[index] !== '(') break
    index += 1
    const row: unknown[] = []
    for (;;) {
      row.push(readValue())
      skipSpace()
      if (body[index] === ',') { index += 1; continue }
      if (body[index] === ')') { index += 1; break }
      break
    }
    rows.push(row)
    skipSpace()
    if (body[index] === ',') { index += 1; continue }
    break
  }
  return rows
}

/** 按分号切 SQL，引号里的分号不算。够用就行：pg_dump 的语句只在引号里和末尾出现分号。 */
export function splitStatements(sql: string): string[] {
  const out: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let dollar: string | null = null
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!
    if (dollar) {
      if (sql.startsWith(dollar, index)) { current += dollar; index += dollar.length - 1; dollar = null; continue }
      current += char
      continue
    }
    if (quote) {
      if (char === quote && sql[index + 1] === quote) { current += char + char; index += 1; continue }
      if (char === quote) quote = null
      current += char
      continue
    }
    if (char === "'" || char === '"') { quote = char; current += char; continue }
    if (char === '$') {
      const tag = /^\$[A-Za-z_]*\$/u.exec(sql.slice(index))
      if (tag) { dollar = tag[0]; current += dollar; index += dollar.length - 1; continue }
    }
    if (char === ';') { out.push(current); current = ''; continue }
    current += char
  }
  if (current.trim()) out.push(current)
  return out
}

/** 一段 SQL 文本里各张表的数据。COPY 一段一段读，INSERT 一行一条读；同一个表两边都有就合起来。 */
export function readSql(sql: string): DumpContents {
  const tables = new Map<string, DumpTable>()
  const skipped: string[] = []
  let plain = ''
  const lines = sql.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const start = COPY_HEAD.exec(line)
    if (!start) { plain += `${line}\n`; continue }
    const name = start[1]!
    const table = tables.get(name) ?? { name, columns: columnList(start[2]!), rows: [] }
    table.columns = columnList(start[2]!)
    tables.set(name, table)
    for (index += 1; index < lines.length; index += 1) {
      const row = lines[index]!
      if (row === '\\.' || row === '\\.\r') break
      table.rows.push(copyRow(row.replace(/\r$/u, '')))
    }
  }

  for (const statement of splitStatements(plain)) {
    const insert = INSERT_HEAD.exec(statement)
    if (insert) {
      const name = insert[1]!
      const rows = insertRows(statement)
      if (!rows) { skipped.push(name); continue }
      const table = tables.get(name) ?? { name, columns: [], rows: [] }
      if (insert[2]) table.columns = columnList(insert[2])
      table.rows.push(...rows)
      tables.set(name, table)
      continue
    }
    const copy = COPY_HEAD.exec(statement.trim())
    if (copy) skipped.push(copy[1]!)
  }
  return { tables, skipped }
}

/** 自定义格式的备份：交给本机的 pg_restore 转成 SQL。 */
async function customFormatToSql(file: string): Promise<string> {
  let tool: string | null = null
  for (const candidate of PG_RESTORE_CANDIDATES) {
    if (!candidate.includes('/') || !existsSync(candidate)) continue
    if (await canRead(candidate, file)) { tool = candidate; break }
  }
  if (!tool) {
    throw new Error('这个备份是 PostgreSQL 的二进制格式（-Fc），本机的 pg_restore 都读不了它（版本比备份旧）。装一个和线上库同版本或更新的客户端（brew install postgresql@18）再试')
  }
  const dir = await mkdtemp(join(tmpdir(), 'fa-import-'))
  const out = join(dir, 'dump.sql')
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(tool, ['-f', out, '--no-owner', '--no-privileges', '--no-comments', file], { stdio: ['ignore', 'ignore', 'pipe'] })
      let message = ''
      child.stderr.on('data', (chunk: Buffer) => { message += chunk.toString('utf8') })
      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`pg_restore 读不了这个备份：${message.trim().slice(0, 300)}`))
      })
    })
    return await readFile(out, 'utf8')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** 主入口：看文件头决定是哪种格式，读成各张表的数据。 */
export async function readBackup(file: string): Promise<DumpContents> {
  const handle = await open(file, 'r')
  const head = Buffer.alloc(5)
  try {
    await handle.read(head, 0, 5, 0)
  } finally {
    await handle.close()
  }
  if (head.toString('latin1') === 'PGDMP') return readSql(await customFormatToSql(file))
  return readSql(await readFile(file, 'utf8'))
}