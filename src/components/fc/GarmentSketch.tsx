type GarmentSketchProps = { type: string }

export default function GarmentSketch({ type }: GarmentSketchProps) {
  const name = type.toLowerCase().replace(/[_-]/g, ' ')
  const isSet = /set|pajama|salwar|with trousers|with palazzo|with chudidar|with farsi|with patiala|with bottom|suit/.test(name)
  const isPalazzo = /palazzo/.test(name)
  const isPants = !isSet && /pant|trouser|palazzo/.test(name)
  const isBlouse = /blouse/.test(name)
  const isDress = /dress|lehenga|anarkali/.test(name)
  const isJacket = /jacket|blazer|waistcoat|suit/.test(name)
  const isShort = isBlouse || /shirt/.test(name) || isJacket
  const hem = isShort ? 112 : 160
  const top = `M48 28 L67 20 Q80 39 93 20 L112 28 L137 64 L119 77 L108 57 L${isDress ? 130 : 110} ${hem} L${isDress ? 30 : 50} ${hem} L52 57 L41 77 L23 64 Z`
  return (
    <svg viewBox="0 0 160 210" role="img" aria-label={`${type} sketch`} className="h-full w-full" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      {isPants ? (
        <>
          <path d={isPalazzo ? "M48 26 H112 L128 180 H91 L80 78 L69 180 H32 Z" : "M48 26 H112 L120 180 H91 L80 78 L69 180 H40 Z"} fill="currentColor" fillOpacity=".06" />
          <path d="M48 36 H112 M80 26 V65 M50 44 L62 58 M110 44 L98 58" />
        </>
      ) : (
        <>
          {isSet && <path d={isPalazzo ? "M55 145 H105 L118 198 H87 L80 168 L73 198 H42 Z" : "M55 145 H105 L112 198 H87 L80 168 L73 198 H48 Z"} fill="currentColor" fillOpacity=".06" />}
          <path d={top} fill="currentColor" fillOpacity=".06" />
          <path d="M67 20 Q80 50 93 20 M80 37 V65 M76 49 H84 M76 58 H84" />
          <path d={`M${isDress ? 32 : 50} ${hem - 7} H${isDress ? 128 : 110}`} />
          {isBlouse && <path d="M52 90 Q80 102 108 90 M62 72 L66 109 M98 72 L94 109" />}
          {isJacket && <path d="M67 20 L58 50 L80 73 L102 50 L93 20 M80 73 V112 M57 82 H68 M92 82 H103" />}
          {isDress && <path d="M51 78 H109 M60 82 L49 150 M80 82 V150 M100 82 L111 150" />}
          {!isShort && !isDress && <path d="M51 131 V153 M109 131 V153" />}
        </>
      )}
    </svg>
  )
}