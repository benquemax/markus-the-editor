/**
 * Image Viewer Component
 *
 * Renders images centered with zoom, rotate, and fit-to-window controls, plus
 * a collapsible Image Metadata drawer (toggled via the responsive `Metadata`
 * switch in the toolbar) showing technical properties, read-only camera EXIF,
 * and editable embedded metadata (PNG tEXt/iTXt, JPEG XMP, SVG title/desc/meta)
 * that saves losslessly back to the image file.
 */

import { forwardRef, useState, useCallback, useRef, useEffect, useImperativeHandle, useMemo } from 'react'
import { ZoomIn, ZoomOut, RotateCw, Maximize2, Tag, Image as ImageIcon, Plus, X, Save } from 'lucide-react'
import { getMimeType } from '../../lib/fileTypes'
import { extractImageMetadata, ImageMetadataEntry, writeImageMetadata } from '../../lib/imageMetadata'
import { cn } from '../../lib/utils'
import { ToolbarSwitchButton } from '../DocumentToolbarSwitch'
import { useCompactToolbar } from '../../lib/useCompactToolbar'

export interface ImageViewerHandle {
  toggleMetadata: () => void
}

interface ImageViewerProps {
  data: string           // Base64 encoded image data
  filePath: string       // File path for MIME type & metadata extraction
  isDirty?: boolean
  onBinaryChange?: (newBase64Data: string) => void
  onSave?: () => void
}

const ZOOM_STEP = 0.25
const MIN_ZOOM = 0.1
const MAX_ZOOM = 5
const COMPACT_THRESHOLD_PX = 460
const QUICK_METADATA_KEYS = ['Title', 'Author', 'Description', 'Copyright', 'Keywords']

const INPUT_CLASS = cn(
  'px-2.5 py-1.5 text-xs rounded-md',
  'bg-background border border-border/80',
  'text-foreground placeholder:text-muted-foreground/50',
  'outline-none focus:ring-2 focus:ring-ring/40 focus:border-ring transition-colors'
)

export const ImageViewer = forwardRef<ImageViewerHandle, ImageViewerProps>(function ImageViewer(
  { data, filePath, isDirty = false, onBinaryChange, onSave },
  ref
) {
  const [zoom, setZoom] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [showMetadata, setShowMetadata] = useState(false)
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const isCompact = useCompactToolbar(toolbarRef, COMPACT_THRESHOLD_PX)

  const mimeType = getMimeType(filePath)
  const dataUrl = `data:${mimeType};base64,${data}`

  // Reset view transforms only when switching to a different file path
  useEffect(() => {
    setNaturalSize(null)
    setZoom(1)
    setRotation(0)
  }, [filePath])

  const handleToggleMetadata = useCallback(() => {
    setShowMetadata(v => !v)
  }, [])

  useImperativeHandle(ref, () => ({
    toggleMetadata: handleToggleMetadata
  }), [handleToggleMetadata])

  const metadata = useMemo(
    () =>
      extractImageMetadata({
        filePath,
        mimeType,
        base64Data: data,
        naturalWidth: naturalSize?.width,
        naturalHeight: naturalSize?.height
      }),
    [filePath, mimeType, data, naturalSize]
  )

  // Local editable rows mirror embedded editableFields while allowing empty draft rows
  const [draftFields, setDraftFields] = useState<ImageMetadataEntry[]>(() => metadata.editableFields)
  const lastSyncedDataRef = useRef<string>(data)
  const lastFilePathRef = useRef<string>(filePath)

  useEffect(() => {
    if (filePath !== lastFilePathRef.current || data !== lastSyncedDataRef.current) {
      lastFilePathRef.current = filePath
      lastSyncedDataRef.current = data
      setDraftFields(metadata.editableFields)
    }
  }, [filePath, data, metadata.editableFields])

  const commitFields = useCallback((nextFields: ImageMetadataEntry[]) => {
    setDraftFields(nextFields)
    if (!metadata.editable || !onBinaryChange) return
    const updatedBase64 = writeImageMetadata({
      mimeType,
      base64Data: data,
      fields: nextFields
    })
    lastSyncedDataRef.current = updatedBase64
    if (updatedBase64 !== data) {
      onBinaryChange(updatedBase64)
    }
  }, [metadata.editable, onBinaryChange, mimeType, data])

  const handleFieldChange = useCallback((index: number, prop: keyof ImageMetadataEntry, value: string) => {
    const next = draftFields.map((f, i) => (i === index ? { ...f, [prop]: value } : f))
    commitFields(next)
  }, [draftFields, commitFields])

  const handleAddField = useCallback((presetLabel = '') => {
    const next = [...draftFields, { label: presetLabel, value: '' }]
    setDraftFields(next)
  }, [draftFields])

  const handleDeleteField = useCallback((index: number) => {
    const next = draftFields.filter((_, i) => i !== index)
    commitFields(next)
  }, [draftFields, commitFields])

  const handleImageLoad = useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight })
    }
  }, [])

  const handleZoomIn = useCallback(() => {
    setZoom(z => Math.min(z + ZOOM_STEP, MAX_ZOOM))
  }, [])

  const handleZoomOut = useCallback(() => {
    setZoom(z => Math.max(z - ZOOM_STEP, MIN_ZOOM))
  }, [])

  const handleRotate = useCallback(() => {
    setRotation(r => (r + 90) % 360)
  }, [])

  const handleFitToWindow = useCallback(() => {
    if (!containerRef.current || !imageRef.current) return

    const container = containerRef.current
    const image = imageRef.current

    const containerWidth = container.clientWidth - 40
    const containerHeight = container.clientHeight - 80
    const imageWidth = image.naturalWidth
    const imageHeight = image.naturalHeight

    if (imageWidth === 0 || imageHeight === 0) return

    const widthRatio = containerWidth / imageWidth
    const heightRatio = containerHeight / imageHeight
    const fitZoom = Math.min(widthRatio, heightRatio, 1)

    setZoom(fitZoom)
    setRotation(0)
  }, [])

  const handleWheel = useCallback((e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      const delta = e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP
      setZoom(z => Math.max(MIN_ZOOM, Math.min(z + delta, MAX_ZOOM)))
    }
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    container.addEventListener('wheel', handleWheel, { passive: false })
    return () => container.removeEventListener('wheel', handleWheel)
  }, [handleWheel])

  const zoomPercentage = Math.round(zoom * 100)

  const summaryItems = [
    { label: 'File', value: metadata.fileName },
    { label: 'Format', value: `${metadata.format} (${metadata.mimeType})` },
    ...(metadata.width && metadata.height
      ? [
          { label: 'Dimensions', value: `${metadata.width} × ${metadata.height} px` },
          { label: 'Aspect Ratio', value: metadata.aspectRatio || '—' },
          { label: 'Resolution', value: metadata.megapixels || '—' }
        ]
      : []),
    { label: 'File Size', value: `${metadata.formattedSize} (${metadata.byteSize.toLocaleString()} B)` },
    ...(metadata.filePath ? [{ label: 'Path', value: metadata.filePath }] : [])
  ]

  const existingKeysLower = new Set(draftFields.map(f => f.label.trim().toLowerCase()))
  const unusedQuickKeys = QUICK_METADATA_KEYS.filter(k => !existingKeysLower.has(k.toLowerCase()))

  return (
    <div ref={containerRef} className="h-full flex flex-col bg-background">
      {/* Toolbar */}
      <div
        ref={toolbarRef}
        data-compact-switches={isCompact ? 'true' : 'false'}
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border/70 bg-background/80 backdrop-blur-sm flex-shrink-0"
      >
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={handleZoomOut}
            className="flex items-center justify-center w-7 h-7 hover:bg-accent/70 text-muted-foreground hover:text-foreground rounded-md transition-colors disabled:opacity-40"
            title="Zoom Out"
            aria-label="Zoom Out"
            disabled={zoom <= MIN_ZOOM}
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-xs text-muted-foreground min-w-[3.25rem] text-center font-mono">
            {zoomPercentage}%
          </span>
          <button
            type="button"
            onClick={handleZoomIn}
            className="flex items-center justify-center w-7 h-7 hover:bg-accent/70 text-muted-foreground hover:text-foreground rounded-md transition-colors disabled:opacity-40"
            title="Zoom In"
            aria-label="Zoom In"
            disabled={zoom >= MAX_ZOOM}
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <div className="w-px h-4 bg-border/80 mx-1" />
          <button
            type="button"
            onClick={handleRotate}
            className="flex items-center justify-center w-7 h-7 hover:bg-accent/70 text-muted-foreground hover:text-foreground rounded-md transition-colors"
            title="Rotate 90°"
            aria-label="Rotate 90 degrees"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitToWindow}
            className="flex items-center justify-center w-7 h-7 hover:bg-accent/70 text-muted-foreground hover:text-foreground rounded-md transition-colors"
            title="Fit to Window"
            aria-label="Fit to Window"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          {metadata.width && metadata.height && !isCompact && (
            <span className="ml-2 text-[11px] text-muted-foreground font-mono truncate">
              {metadata.width} × {metadata.height} · {metadata.formattedSize}
            </span>
          )}
        </div>

        {/* Right utility switch: Image Metadata */}
        <div className="flex items-center gap-1 flex-shrink-0">
          <ToolbarSwitchButton
            icon={<Tag className="w-3.5 h-3.5" />}
            label="Metadata"
            active={showMetadata}
            compact={isCompact}
            onClick={handleToggleMetadata}
            indicatorDot={metadata.editableFields.length > 0 || metadata.embedded.length > 0}
            title={showMetadata ? 'Hide Image Metadata' : 'Show & Edit Image Metadata'}
            dataTestId="toolbar-switch-metadata"
          />
        </div>
      </div>

      {/* Collapsible Image Metadata Drawer (technical facts + editable embedded properties) */}
      <div
        data-testid="image-metadata-drawer"
        className={cn(
          'flex-shrink-0 overflow-hidden transition-[max-height] duration-200 ease-in-out',
          showMetadata ? 'max-h-[440px]' : 'max-h-0'
        )}
      >
        <div className="px-4 py-3 border-b border-border/80 bg-muted/30 overflow-y-auto max-h-[440px] thin-scrollbar">
          <div className="max-w-[780px] mx-auto space-y-3.5">
            {/* Read-only file & technical properties */}
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                <ImageIcon className="w-3.5 h-3.5" />
                <span>Image Metadata</span>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-2 text-xs">
                {summaryItems.map(item => (
                  <div key={item.label} className="min-w-0">
                    <dt className="text-[11px] text-muted-foreground">{item.label}</dt>
                    <dd className="font-medium text-foreground truncate" title={item.value}>
                      {item.value}
                    </dd>
                  </div>
                ))}
                {metadata.details.map(item => (
                  <div key={item.label} className="min-w-0">
                    <dt className="text-[11px] text-muted-foreground">{item.label}</dt>
                    <dd className="font-medium text-foreground truncate" title={item.value}>
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            {/* Editable embedded metadata properties (PNG tEXt/iTXt, JPEG XMP, SVG XML) */}
            <div className="pt-2.5 border-t border-border/60">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <Tag className="w-3 h-3" />
                  <span>Embedded Properties</span>
                </div>
                {metadata.editable && onBinaryChange && (
                  <div className="flex items-center gap-1.5">
                    {isDirty && onSave && (
                      <button
                        type="button"
                        onClick={onSave}
                        className="flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                        title="Save image with updated metadata (Ctrl+S)"
                      >
                        <Save className="w-3 h-3" />
                        <span>Save Image</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleAddField('')}
                      className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 rounded-md transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add property</span>
                    </button>
                  </div>
                )}
              </div>

              {metadata.editable && onBinaryChange ? (
                <div className="space-y-2">
                  {draftFields.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-0.5">
                      No embedded metadata properties yet. Add a property below to embed it losslessly into this {metadata.format} file.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {draftFields.map((field, index) => (
                        <div key={index} className="flex items-center gap-2">
                          <input
                            type="text"
                            value={field.label}
                            onChange={e => handleFieldChange(index, 'label', e.target.value)}
                            placeholder="Property (e.g. Title, Author)"
                            aria-label={`Metadata key ${index + 1}`}
                            className={cn('w-[30%] font-mono', INPUT_CLASS)}
                          />
                          <input
                            type="text"
                            value={field.value}
                            onChange={e => handleFieldChange(index, 'value', e.target.value)}
                            placeholder="Value"
                            aria-label={`Metadata value ${index + 1}`}
                            className={cn('flex-1', INPUT_CLASS)}
                          />
                          <button
                            type="button"
                            onClick={() => handleDeleteField(index)}
                            className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors rounded-md"
                            title="Remove property"
                            aria-label={`Remove ${field.label || 'property'}`}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {unusedQuickKeys.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                      <span className="text-[11px] text-muted-foreground">Quick add:</span>
                      {unusedQuickKeys.map(key => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleAddField(key)}
                          className="text-[11px] px-2 py-0.5 rounded-md border border-border/80 bg-background text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                        >
                          + {key}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Embedded metadata editing is supported for PNG, JPEG, and SVG images.
                </p>
              )}
            </div>

            {/* Read-only camera EXIF (JPEG) */}
            {metadata.embedded.length > 0 && (
              <div className="pt-2.5 border-t border-border/60">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
                  Camera EXIF (Read-Only)
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-1.5 text-xs">
                  {metadata.embedded.map((item, idx) => (
                    <div key={`${item.label}-${idx}`} className="min-w-0">
                      <dt className="text-[11px] text-muted-foreground">{item.label}</dt>
                      <dd className="text-foreground truncate" title={item.value}>
                        {item.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Rendered Image Canvas */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-4 thin-scrollbar">
        <img
          ref={imageRef}
          src={dataUrl}
          alt={metadata.fileName}
          onLoad={handleImageLoad}
          className={cn(
            'max-w-none transition-transform duration-200 rounded-md',
            // Checkerboard background for transparent images
            'bg-[repeating-conic-gradient(#80808020_0%_25%,transparent_0%_50%)]',
            'bg-[length:16px_16px]'
          )}
          style={{
            transform: `scale(${zoom}) rotate(${rotation}deg)`,
            transformOrigin: 'center center'
          }}
          draggable={false}
        />
      </div>
    </div>
  )
})

ImageViewer.displayName = 'ImageViewer'
