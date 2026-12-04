// JSON 파일 저장소. 쓰기는 한 번에 하나씩(직렬화)하고 임시 파일 → 이름 바꾸기로 원자적으로 저장한다.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const EMPTY = () => ({ watches: [], snapshots: [], alerts: [], approvals: [], bookings: [] });

export function openStore(file) {
  let db = EMPTY();
  if (file && existsSync(file)) db = { ...EMPTY(), ...JSON.parse(readFileSync(file, 'utf8')) };
  const save = () => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(db, null, 1));
    renameSync(`${file}.tmp`, file);
  };
  return {
    id: randomUUID,
    read: () => db,
    /** fn은 동기 함수여야 한다. 그래서 두 요청이 같은 승인을 동시에 쓰는 일이 생기지 않는다. */
    update(fn) { const r = fn(db); save(); return r; },
  };
}
