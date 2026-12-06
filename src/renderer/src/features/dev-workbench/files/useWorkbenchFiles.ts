import { useCallback, useEffect, useRef, useState } from 'react'
import type { FilePreviewResult } from '../../../../../shared/file-preview'
import type { FileTab, FileView, TabMenuState } from '../dev-workbench-ui'
import { api, baseName, errorText, samePath } from '../dev-workbench-ui'

type Notice = { tone: 'ok' | 'error'; text: string } | null

function defaultViewFor(preview: FilePreviewResult): FileView {
  if (preview.kind === 'image') return 'image'
  if (preview.kind === 'binary') return 'hex'
  return 'text'
}

function viewAvailable(view: FileView, preview: FilePreviewResult | null): boolean {
  if (!preview) return false
  if (view === 'image') return preview.kind === 'image'
  if (view === 'text') return preview.kind === 'text'
  // 文本、图片、二进制都可以看十六进制。
  return true
}

interface Options {
  root: string | null
  setSelected: (path: string | null) => void
  setPreviewTab: (tab: 'app' | 'file') => void
  setNotice: (notice: Notice) => void
}

// 文件预览的 tab 生命周期：打开/关闭/编辑/保存都在这里，
// 面板只负责把当前 tab 交给 FilePreview 并处理 Ctrl+S。
export function useWorkbenchFiles({ root, setSelected, setPreviewTab, setNotice }: Options) {
  const [fileTabs, setFileTabs] = useState<FileTab[]>([])
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null)
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null)
  const activeFileTab = fileTabs.find((tab) => samePath(tab.path, activeFilePath)) ?? null
  const filePreviewPath = activeFileTab?.path ?? null
  const filePreview = activeFileTab?.preview ?? null
  const filePreviewLoading = activeFileTab?.loading ?? false
  const filePreviewError = activeFileTab?.error ?? null
  const fileEditing = activeFileTab?.editing ?? false
  const fileDraft = activeFileTab?.draft ?? ''
  const fileSaving = activeFileTab?.saving ?? false
  const fileSaveError = activeFileTab?.saveError ?? null
  const fileView: FileView = activeFileTab?.view ?? 'text'
  const fileDirty = Boolean(
    activeFileTab?.editing &&
      activeFileTab.preview?.kind === 'text' &&
      activeFileTab.draft !== (activeFileTab.preview.text ?? ''),
  )
  const fileSeqRef = useRef(0)

  // 根目录变了，旧预览可能已经不在工作区内；直接清空所有文件 tab，避免读到越界路径。
  useEffect(() => {
    setPreviewTab('app')
    setFileTabs([])
    setActiveFilePath(null)
    setTabMenu(null)
  }, [root, setPreviewTab])

  const discardFileEdit = useCallback((): boolean => {
    const dirtyCount = fileTabs.filter(
      (tab) =>
        tab.editing && tab.preview?.kind === 'text' && tab.draft !== (tab.preview.text ?? ''),
    ).length
    if (!dirtyCount) return true
    return window.confirm(
      dirtyCount === 1
        ? '文件有未保存的修改，确定放弃吗？'
        : `${dirtyCount} 个文件有未保存的修改，确定放弃吗？`,
    )
  }, [fileTabs])

  const previewFile = useCallback(
    async (path: string): Promise<void> => {
      setSelected(path)
      setPreviewTab('file')
      setActiveFilePath(path)
      const seq = ++fileSeqRef.current
      setFileTabs((current) => {
        const existing = current.find((tab) => samePath(tab.path, path))
        if (existing?.saving) return current
        const next: FileTab = {
          path,
          // 重新读取时先保留旧内容，避免整块闪成空白；首次打开才从 loading 开始。
          preview: existing?.preview ?? null,
          loading: !existing?.editing,
          error: null,
          editing: existing?.editing ?? false,
          draft: existing?.draft ?? '',
          saving: false,
          saveError: null,
          seq,
          view: existing?.view ?? 'text',
        }
        return existing
          ? current.map((tab) => (samePath(tab.path, path) ? next : tab))
          : [...current, next]
      })
      if (!root) {
        setFileTabs((current) =>
          current.map((tab) =>
            samePath(tab.path, path) && tab.seq === seq
              ? { ...tab, loading: false, error: '没有打开工作区' }
              : tab,
          ),
        )
        return
      }
      try {
        const result: FilePreviewResult = await window.personWorkbench.files.readFile(root, path)
        // 同一个文件重复点开时只让最后一次请求落地；其他 tab 不受影响。
        setFileTabs((current) => current.map((tab) => {
          if (!samePath(tab.path, path) || tab.seq !== seq) return tab
          // 编辑期间的预览是草稿的基线。重读只检查磁盘变化，保存后才更新基线。
          if (tab.editing) {
            return {
              ...tab,
              saveError: result.version === tab.preview?.version && result.editable
                ? null
                : '文件已在磁盘上修改，已保留草稿',
            }
          }
          return {
            ...tab,
            preview: result,
            loading: false,
            error: null,
            view: viewAvailable(tab.view, result) ? tab.view : defaultViewFor(result),
          }
        }))
      } catch (error) {
        setFileTabs((current) =>
          current.map((tab) =>
            samePath(tab.path, path) && tab.seq === seq
              ? tab.editing
                ? { ...tab, loading: false, saveError: `读取磁盘版本失败，已保留草稿。${errorText(error)}` }
                : { ...tab, loading: false, error: errorText(error) }
              : tab,
          ),
        )
      }
    },
    [root, setSelected, setPreviewTab],
  )

  const closeFileTab = useCallback(
    (path: string, force = false): boolean => {
      const index = fileTabs.findIndex((tab) => samePath(tab.path, path))
      if (index < 0) return true
      const tab = fileTabs[index]
      const dirty =
        tab.editing && tab.preview?.kind === 'text' && tab.draft !== (tab.preview.text ?? '')
      if (dirty && !force && !window.confirm(`「${tab.preview?.name ?? baseName(path)}」有未保存的修改，确定关闭吗？`)) {
        return false
      }
      const next = fileTabs.filter((item) => !samePath(item.path, path))
      setFileTabs(next)
      if (samePath(activeFilePath, path)) {
        const fallback = next[Math.min(index, next.length - 1)]?.path ?? null
        setActiveFilePath(fallback)
        if (!fallback) setPreviewTab('app')
      }
      return true
    },
    [activeFilePath, fileTabs, setPreviewTab],
  )

  // 批量关闭（其他/右侧/全部）只确认一次，避免脏文件多时连续弹窗。
  const closeFileTabs = useCallback(
    (paths: string[], force = false): void => {
      const closing = fileTabs.filter((tab) => paths.some((path) => samePath(path, tab.path)))
      const dirtyCount = closing.filter(
        (tab) =>
          tab.editing && tab.preview?.kind === 'text' && tab.draft !== (tab.preview.text ?? ''),
      ).length
      if (dirtyCount && !force && !window.confirm(`${dirtyCount} 个文件有未保存的修改，确定关闭吗？`)) {
        return
      }
      const next = fileTabs.filter((tab) => !paths.some((path) => samePath(path, tab.path)))
      setFileTabs(next)
      if (activeFilePath && paths.some((path) => samePath(path, activeFilePath))) {
        setActiveFilePath(next[next.length - 1]?.path ?? null)
        if (!next.length) setPreviewTab('app')
      }
      setTabMenu(null)
    },
    [activeFilePath, fileTabs, setPreviewTab],
  )

  const openExternalFile = useCallback(
    async (path: string): Promise<void> => {
      if (!root) return
      try {
        await api().openPath(path, root)
      } catch (error) {
        setNotice({ tone: 'error', text: errorText(error) })
      }
    },
    [root, setNotice],
  )

  const startFileEditing = useCallback((): void => {
    if (!filePreviewPath || !filePreview || filePreview.kind !== 'text' || !filePreview.editable) return
    setFileTabs((current) =>
      current.map((tab) =>
        samePath(tab.path, filePreviewPath) && !tab.editing && !tab.loading
          ? { ...tab, draft: tab.preview?.text ?? '', editing: true, saveError: null }
          : tab,
      ),
    )
  }, [filePreview, filePreviewPath])

  const cancelFileEditing = useCallback((): void => {
    if (!filePreviewPath || fileSaving) return
    if (!discardFileEdit()) return
    setFileTabs((current) =>
      current.map((tab) =>
        samePath(tab.path, filePreviewPath)
          ? { ...tab, editing: false, draft: '', saveError: null }
          : tab,
      ),
    )
    void previewFile(filePreviewPath)
  }, [discardFileEdit, filePreviewPath, fileSaving, previewFile])

  const saveFileEdits = useCallback(async (): Promise<void> => {
    if (!activeFileTab || !root) return
    const tab = activeFileTab
    if (!tab.editing || !tab.preview || tab.preview.kind !== 'text' || tab.saving) return
    if (tab.draft === (tab.preview.text ?? '')) return
    const expectedVersion = tab.preview.version
    if (!expectedVersion) {
      setFileTabs((current) =>
        current.map((item) =>
          samePath(item.path, tab.path)
            ? { ...item, saveError: '缺少文件版本，请重新打开文件' }
            : item,
        ),
      )
      return
    }

    // 保存期间把 textarea 设为只读，确保下面提交的就是用户按下保存时的内容。
    const draft = tab.draft
    const path = tab.path
    const seq = ++fileSeqRef.current
    setFileTabs((current) =>
      current.map((item) =>
        samePath(item.path, path) ? { ...item, seq, saving: true, saveError: null } : item,
      ),
    )
    try {
      let result = await window.personWorkbench.files.writeFile(
        root,
        path,
        draft,
        expectedVersion,
        false,
      )
      if (result.conflict) {
        // 磁盘版本已经变了：必须让用户确认覆盖，不能静默丢掉别人的修改。
        const overwrite = window.confirm('文件已在磁盘上修改。继续保存会覆盖磁盘上的版本，是否继续？')
        if (!overwrite) {
          setFileTabs((current) =>
            current.map((item) =>
              samePath(item.path, path) && item.seq === seq
                ? { ...item, saving: false, saveError: '文件已在磁盘上修改，未保存' }
                : item,
            ),
          )
          return
        }
        // 用户确认覆盖的是这次检测到的版本。确认期间若再次变化，仍需保留新内容。
        if (result.currentVersion) {
          result = await window.personWorkbench.files.writeFile(root, path, draft, result.currentVersion, false)
        }
      }
      if (!result.ok || !result.version) {
        setFileTabs((current) =>
          current.map((item) =>
            samePath(item.path, path) && item.seq === seq
              ? { ...item, saving: false, saveError: result.conflict ? '文件仍在被修改，未保存' : '保存失败' }
              : item,
          ),
        )
        return
      }
      setFileTabs((current) =>
        current.map((item) =>
          samePath(item.path, path) && item.seq === seq && item.preview
            ? {
                ...item,
                preview: {
                  ...item.preview,
                  text: draft,
                  size: result.size ?? item.preview.size,
                  version: result.version,
                  lineEnding: result.lineEnding ?? item.preview.lineEnding,
                  bom: result.bom ?? item.preview.bom,
                },
                draft,
                saving: false,
              }
            : item,
        ),
      )
    } catch (error) {
      setFileTabs((current) =>
        current.map((item) =>
          samePath(item.path, path) && item.seq === seq
            ? { ...item, saving: false, saveError: errorText(error) }
            : item,
        ),
      )
    }
  }, [activeFileTab, root])

  const setFileView = useCallback(
    (view: FileView): void => {
      const path = activeFileTab?.path
      if (!path) return
      setFileTabs((current) =>
        current.map((tab) => (samePath(tab.path, path) ? { ...tab, view } : tab)),
      )
    },
    [activeFileTab],
  )

  return {
    fileTabs,
    setFileTabs,
    activeFilePath,
    setActiveFilePath,
    tabMenu,
    setTabMenu,
    activeFileTab,
    filePreviewPath,
    filePreview,
    filePreviewLoading,
    filePreviewError,
    fileEditing,
    fileDraft,
    fileSaving,
    fileSaveError,
    fileDirty,
    fileView,
    setFileView,
    discardFileEdit,
    previewFile,
    closeFileTab,
    closeFileTabs,
    openExternalFile,
    startFileEditing,
    cancelFileEditing,
    saveFileEdits,
  }
}
