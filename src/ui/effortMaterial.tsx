import { memo, useCallback, useLayoutEffect, useRef } from 'react'
import { View } from 'react-native'
import { WebView } from 'react-native-webview'
import { fragment, surface } from './effortDesktop'
import { effortPaint } from './desktopPalette'
import { effortThumb } from './phoneSelection'

// A local transparent GPU surface. Only normalized numbers and booleans cross
// the boundary, never a model name, a prompt, a URL or a conversation.
const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>html,body{margin:0;background:transparent;overflow:hidden}canvas{display:block;width:100%;height:42px}
#knob{position:absolute;left:-13.5px;top:7.5px;width:27px;height:27px;border-radius:50%;
box-shadow:0 1px 3px rgb(8 21 48 / 8%),0 3px 8px rgb(8 21 48 / 7%);display:grid;place-items:center}
svg{display:none;color:white}</style>
<canvas></canvas><div id="knob"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 16c5 0 7-8 12-8a4 4 0 0 1 0 8c-5 0-7-8-12-8a4 4 0 1 0 0 8Z"/></svg></div>
<script>
const fragment = ${JSON.stringify(fragment)};
${surface}
const canvas = document.querySelector('canvas'), knob = document.getElementById('knob'), icon = knob.querySelector('svg');
const levels = ['off','low','medium','high','xhigh','max','ultra','persistent'];
let gpu, motion, target, position, level, end, dark, until, raf, timer, ready = false;
const send = value => window.ReactNativeWebView.postMessage(value);
function stop(){cancelAnimationFrame(raf);clearTimeout(timer)}
function draw(now){
  stop();
  if(!target || !gpu || document.hidden) return;
  const width = canvas.clientWidth - 16;
  if(width <= 2 * trackInset) return;
  const frame = motion.frame(target, now);
  position = frame.ratio;
  gpu.paint(frame, width, end, level, target.reduced, dark);
  icon.style.display = level === 'persistent' ? 'block' : 'none';
  const x = 8 + trackInset + (width - 2 * trackInset) * position;
  knob.style.transform = 'translateX(' + x + 'px) scale(' + (1 + .024 * frame.press + .022 * frame.squeeze) + ')';
  if(!ready){ready=true;send('painted')}
  if(target.reduced) return;
  if(target.held || now < until) raf = requestAnimationFrame(draw);
  else if(level !== 'off') timer=setTimeout(()=>{raf=requestAnimationFrame(draw)},22);
}
window.updateEffort = ([ratio,held,reduced,paint,limit,night])=>{
  const now = performance.now();
  const release = target && !held && !reduced && (target.held || target.ratio !== ratio) && position !== ratio
    ? { from:position, at:now, distancePx:Math.abs(position-ratio)*(canvas.clientWidth-16-2*trackInset) } : undefined;
  target = {ratio,held,reduced,release};
  if(!motion) motion=new EffortMotion(target);
  level=levels[paint];end=limit;dark=night;until=now+360;
  draw(now);
};
function init(){
  gpu=createEffortSurface(canvas);
  if(gpu) send('ready');else send('fallback');
}
canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();stop();gpu=null;ready=false;send('fallback')});
canvas.addEventListener('webglcontextrestored',init);
window.addEventListener('resize',()=>draw(performance.now()));
document.addEventListener('visibilitychange',()=>draw(performance.now()));
window.addEventListener('pagehide',()=>{stop();gpu?.dispose()});
init();
</script>`
const source = { html }
const localOnly = (request: { url: string }) => request.url === 'about:blank' || request.url.startsWith('data:text/html')

export const EffortMaterial = memo(function EffortMaterial({ level, ratio, held, reduced, dark, end, onReady }: {
  level: string; ratio: number; held: boolean; reduced: boolean; dark: boolean; end: number
  onReady: (visible: boolean) => void
}) {
  const ref = useRef<WebView<object>>(null)
  const loaded = useRef(false)
  const latest = useRef('')
  const send = useCallback(() => {
    if (loaded.current) ref.current?.injectJavaScript('window.updateEffort?.(' + latest.current + ');true;')
  }, [])
  useLayoutEffect(() => {
    latest.current = JSON.stringify([ratio, held, reduced, effortPaint(level).index, end, dark])
    send()
  }, [ratio, held, reduced, level, end, dark, send])
  const side = effortThumb - 12 - 8
  return (
    <View pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: side, right: side, height: 42, top: -6 }}>
      <WebView<object> ref={ref} source={source} style={{ backgroundColor: 'transparent' }}
        scrollEnabled={false} bounces={false} showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}
        allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
        javaScriptCanOpenWindowsAutomatically={false} mixedContentMode="never" setSupportMultipleWindows={false}
        originWhitelist={['about:blank', 'data:text/html*']} onShouldStartLoadWithRequest={localOnly}
        onMessage={({ nativeEvent: { data } }) => {
          if (data === 'ready') { loaded.current = true; send() }
          if (data === 'painted') onReady(true)
          if (data === 'fallback') { loaded.current = false; onReady(false) }
        }}
        onError={() => onReady(false)} onRenderProcessGone={() => onReady(false)}
        onContentProcessDidTerminate={() => onReady(false)} />
    </View>
  )
})
