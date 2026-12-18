import path from 'node:path';
import {createHash} from 'node:crypto';

export function storage(base,home,custom){
  const standard=path.resolve(home,'.codex');
  if(custom&&!path.isAbsolute(custom))throw Error('CODEX_HOME must be an absolute path');
  const profile=path.resolve(custom||standard);
  const key=process.platform==='win32'?profile.toLowerCase():profile;
  const folder=path.relative(standard,profile)
    ?path.join(base,'profiles',createHash('sha256').update(key).digest('hex').slice(0,24))
    :base;
  return {folder,root:path.join(profile,'sessions')};
}
