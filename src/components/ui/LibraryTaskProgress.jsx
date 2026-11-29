import { formatPercent, formatProgressNumber } from '../../utils/formatPercent.js'

// Library jobs share the same non-blocking footer and keep their own stop action.
export default function LibraryTaskProgress({
  progress, countLabel = 'Game', onCancel, cancelLabel = 'Cancel Import',
}) {
  if (!progress?.text) return null
  return (
    <div role="status" className="absolute bottom-[60px] left-1/2 transform -translate-x-1/2 w-[900px] bg-primary flex items-center justify-center p-2 z-[1500] border border-border opacity-95">
      <div className="flex items-center w-[880px] gap-2">
        <span className="w-[450px] text-[10px] text-text">{progress.text}</span>
        <div className="relative w-[300px]">
          <div className="h-[15px] bg-progressBackground rounded overflow-hidden">
            <div className="h-full bg-progressForeground" style={{ width: `${(progress.progress / (progress.total || 1)) * 100}%` }}></div>
          </div>
          <span
            className="absolute inset-0 flex items-center justify-center gap-1 px-1 text-[10px] text-text overflow-hidden whitespace-nowrap"
            title={progress.title || undefined}
          >
            {progress.percent != null || progress.phase === 'extracting' ? (
              <>
                {progress.title && (
                  <span className="min-w-0 overflow-hidden text-ellipsis">{progress.title}</span>
                )}
                <span className="shrink-0">
                  {formatPercent(progress.percent ?? progress.progress)}
                </span>
              </>
            ) : (
              <>
                {countLabel} {formatProgressNumber(progress.progress, { clamp: false })}/{formatProgressNumber(progress.total, { clamp: false })}
              </>
            )}
          </span>
        </div>
        {progress.canCancel && (
          <button type="button" onClick={onCancel} className="bg-danger hover:bg-dangerHover px-3 py-1 text-[10px] text-white">
            {cancelLabel}
          </button>
        )}
      </div>
    </div>
  )
}
