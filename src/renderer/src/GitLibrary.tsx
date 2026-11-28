import { useState } from 'react'

export interface References {
  branches: string[]
  remotes: string[]
  tags: string[]
  stash: [string,string,string][]
}
export type Section = '' | 'branches' | 'remotes' | 'stash' | 'tags'
type Props = {
  refs: References | null; branch?: string; section: Section; busy: boolean
  setSection: (value: Section) => void
  mutate: (action: string, extra?: Record<string,unknown>) => Promise<boolean>
}

export function GitLibrary({refs,branch,section,busy,setSection,mutate}: Props) {
  const [name,setName] = useState('')
  const [remoteName,setRemoteName] = useState('origin')
  const [url,setUrl] = useState('')
  function toggle(value: Section) { setSection(value === section ? '' : value); setName('') }
  async function save() {
    let success = false
    if (section === 'branches') success = await mutate('branch-create',{name:name.trim()})
    if (section === 'tags') success = await mutate('tag-create',{name:name.trim()})
    if (section === 'stash') success = await mutate('stash-save',{name:name.trim()})
    if (section === 'remotes') success = await mutate('remote-save',{name:remoteName.trim(),url:url.trim()})
    if (success) setName('')
  }
  const groups = [
    ['branches','⑂','分支'],['remotes','☁','远端'],['stash','▤','储藏'],['tags','◇','标签'],
  ] as const
  return <div className="git-library">{groups.map(([id,icon,title]) => <section key={id}>
    <button className="git-library-tab" aria-expanded={section===id} onClick={() => toggle(id)}><i>{icon}</i>{title}<span>{section===id?'⌄':'›'}</span></button>
    {section===id && <div className="git-library-list">
      {id==='branches' && refs?.branches.map(b=><button disabled={busy || b===branch} key={b} onClick={()=>void mutate('branch-switch',{name:b})}>{b===branch?'✓ ':''}{b}</button>)}
      {id==='remotes' && refs?.remotes.map(r=><button key={r} title={r} onClick={()=>{const [n,u]=r.split(/\s+/);setRemoteName(n);setUrl(u)}}>{r.replace(/ \(fetch\)$/,'')}</button>)}
      {id==='tags' && refs?.tags.map(t=><div key={t}>{t}</div>)}
      {id==='stash' && refs?.stash.map(([hash,ref,title])=><button disabled={busy} key={ref} title={title} onClick={()=>void mutate('stash-apply',{id:hash})}>应用 {ref} · {title}</button>)}
      <form onSubmit={e=>{e.preventDefault();void save()}}>
        {id==='remotes' ? <><input aria-label="远端名称" value={remoteName} onChange={e=>setRemoteName(e.target.value)} /><input aria-label="远端 URL" placeholder="远端 URL" value={url} onChange={e=>setUrl(e.target.value)} /></> :
        <input aria-label={title+'名称'} value={name} onChange={e=>setName(e.target.value)} placeholder={id==='stash'?'储藏说明（可选）':title+'名称'} />}
        <button disabled={busy || (id==='remotes' ? !remoteName.trim() || !url.trim() : id!=='stash' && !name.trim())}>
          {{branches:'创建并切换分支',remotes:'保存远端',stash:'储藏当前更改',tags:'创建标签'}[id]}</button>
      </form>
    </div>}
  </section>)}</div>
}
