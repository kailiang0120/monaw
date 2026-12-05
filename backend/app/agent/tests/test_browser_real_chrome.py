"""Main browser workflow against real Chrome with a disposable isolated profile."""
from __future__ import annotations
import asyncio
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, urlopen
from urllib.parse import urlsplit
import pytest
import websockets
from app.skills.browser_use.extension.session import ToolError
from app.skills.browser_use.extension.toolset import BrowserTools

HTML = b'''<!doctype html><meta charset=utf-8><title>Isolated workflow</title>
<style>button,input{display:block;margin:18px;padding:12px}</style>
<input id=email aria-label=Email><input id=upper aria-label="Upper field" oninput="this.value=this.value.toUpperCase()"><input id=secret type=password aria-label="Secret field"><button id=save onclick="window.sent=(window.sent||0)+1;document.querySelector('#status').innerHTML='<p id=success>Saved</p>';history.pushState({},'', '/done')">Save draft</button>
<button id=duplicate>Duplicate</button><button>Duplicate</button><div id=status></div>
<button id=noeffect>No effect</button><button id=dialog onclick="alert('Review')">Show dialog</button>
<form action=/form-target method=post><input id=first name=first aria-label="First field"><input id=second name=second aria-label="Second field">
<button type=submit formaction=/override>Submit locally</button></form>
<iframe title="Accessible frame" src=/frame></iframe>
<iframe title="Inherited srcdoc" srcdoc="<button onclick='parent.document.body.setAttribute(&quot;data-srcdoc&quot;,&quot;clicked&quot;)'>Srcdoc action</button>"></iframe>
<iframe title="Inherited blank" src="about:blank" onload="this.contentDocument.body.innerHTML='<button>Blank action</button>'"></iframe>
<iframe title="Opaque sandbox" sandbox srcdoc="<button>Opaque action</button>"></iframe>'''

class _Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type','text/html')
        self.end_headers()
        self.wfile.write(b'<button onclick="parent.document.querySelector(\'#status\').innerHTML=\'<p id=frameclicked>Frame clicked</p>\'">Frame action</button>' if self.path == '/frame' else HTML)
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length',0)))
        self.send_response(200)
        self.send_header('Content-Type','text/html')
        self.end_headers()
        self.wfile.write(b'<p id=submitted>Submission received</p>')
    def log_message(self,*args):
        pass

@contextmanager
def isolated_chrome(tmp_path, handler=None):
    """Run an explicitly selected test browser in a disposable local-only profile."""
    configured = os.environ.get('MONAW_TEST_CHROME')
    executable = configured or next((p for p in [shutil.which('google-chrome'),shutil.which('chromium'),
        r'C:\Program Files\Google\Chrome\Application\chrome.exe',r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'] if p and Path(p).is_file()),None)
    if configured and not Path(configured).is_file():
        pytest.fail('MONAW_TEST_CHROME must name an installed test browser.')
    if not executable and os.environ.get('MONAW_REQUIRE_BROWSER_TESTS') == '1':
        pytest.fail('The required real-browser contract tests have no Chrome executable.')
    if not executable:
        pytest.skip('Chrome/Chromium required for isolated real-browser integration.')
    http = ThreadingHTTPServer(('127.0.0.1',0),handler or _Page)
    thread = threading.Thread(target=http.serve_forever,daemon=True)
    thread.start()
    profile = tmp_path/'isolated-chrome-profile'
    profile.mkdir()
    chrome_log = open(tmp_path/'chrome-stderr.log','wb')
    process = subprocess.Popen([executable,'--headless=new','--no-first-run','--no-default-browser-check',
        '--enable-logging=stderr',
        '--disable-background-networking','--remote-debugging-port=0','--remote-allow-origins=http://localhost',
        '--user-data-dir='+str(profile),'about:blank'],stdout=subprocess.DEVNULL,stderr=chrome_log)
    try:
        active = profile/'DevToolsActivePort'
        # Cold headless starts on shared Windows runners have exceeded 15s.
        deadline = time.monotonic()+45
        port=None
        while process.poll() is None and time.monotonic()<deadline:
            try:
                port=int(active.read_text().splitlines()[0])
                break
            except (OSError,ValueError,IndexError):
                pass  # Windows can briefly hold the file while Chrome writes it.
            time.sleep(.05)
        if not port:
            chrome_log.flush()
            stderr = (tmp_path/'chrome-stderr.log').read_text(errors='replace')[-2000:]
            state = f'exited with code {process.returncode}' if process.poll() is not None else 'still running after 45s'
            pytest.fail(f'Isolated Chrome did not expose DevTools endpoint ({executable} {state}).\n{stderr}')
        # Port publication precedes renderer readiness on cold Windows starts.
        # Give our owned target the remaining shared startup budget as well.
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            pytest.fail('Isolated Chrome exhausted its startup budget before target creation.')
        request = Request(f'http://127.0.0.1:{port}/json/new?about:blank', method='PUT')
        with urlopen(request, timeout=remaining) as response:
            page = json.load(response)
        yield page['webSocketDebuggerUrl'],f'http://127.0.0.1:{http.server_port}/'
    except BaseException:
        chrome_log.flush()
        stderr = (tmp_path/'chrome-stderr.log').read_text(errors='replace')[-6000:]
        print('Isolated Chrome stderr:\n' + stderr)
        raise
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
        http.shutdown()
        http.server_close()
        thread.join(timeout=3)
        chrome_log.close()

class RealCDPBridge:
    connected = True
    def __init__(self,socket):
        self.socket,self.pending,self.listeners,self.counter,self.url,self.calls=socket,{},[],0,'about:blank',[]
        self.phantom = False
        self.navigation_events = []
        self.reader=asyncio.create_task(self._read())
    def add_listener(self,callback):
        self.listeners.append(callback)
    async def _read(self):
        async for raw in self.socket:
            message=json.loads(raw)
            if 'id' in message:
                future=self.pending.pop(message['id'],None)
                if future and not future.done():
                    future.set_result(message)
            elif 'method' in message:
                params=message.get('params',{})
                if message['method'] in {'Network.requestWillBeSent', 'Network.responseReceived', 'Network.loadingFailed', 'Page.downloadWillBegin'}:
                    payload = params.get('response') or params.get('request') or params
                    self.navigation_events.append({
                        'event': message['method'], 'type': params.get('type'),
                        **{key: payload[key] for key in ('url', 'status', 'mimeType', 'errorText', 'blockedReason', 'canceled') if key in payload},
                    })
                    self.navigation_events = self.navigation_events[-20:]
                if message['method']=='Page.frameNavigated' and not params.get('frame',{}).get('parentId'):
                    self.url=params['frame'].get('url',self.url)
                if message['method']=='Page.navigatedWithinDocument':
                    self.url=params.get('url',self.url)
                for callback in self.listeners:
                    callback({'event':'cdp','tabId':7,'method':message['method'],'params':params})
    async def request(self,method,params=None,*,timeout=30):
        params=params or {}
        if method=='tabs.list':
            return [{'id':7,'url':self.url,'title':'Fixture','active':True,'focusedWindow':True,'phantom':self.phantom}]
        if method=='tabs.activate':
            return await self.cdp('Page.bringToFront',{},timeout)
        assert method=='cdp',method
        return await self.cdp(params['method'],params['params'],timeout)
    async def cdp(self,method,params=None,timeout=30):
        """Relay protocol commands and retain diagnostics for fixture navigation."""
        if method == 'Page.navigate':
            self.navigation_events.clear()
            await self.cdp('Network.enable')
        self.calls.append((method,params or {}))
        self.counter+=1
        request_id=self.counter
        future=asyncio.get_running_loop().create_future()
        self.pending[request_id]=future
        await self.socket.send(json.dumps({'id':request_id,'method':method,'params':params or {}}))
        response=await asyncio.wait_for(future,timeout)
        if 'error' in response:
            raise ToolError(response['error']['message'])
        if method == 'Page.navigate' and response.get('result', {}).get('errorText'):
            pytest.fail(json.dumps({
                'navigation': response['result'], 'events': self.navigation_events,
                'browser': await self.cdp('Browser.getVersion'),
            }, indent=2), pytrace=False)
        return response.get('result',{})
    async def evaluate(self,expression):
        """Expose fixture script failures instead of silently returning None."""
        response = await self.cdp('Runtime.evaluate', {'expression': expression, 'returnByValue': True})
        assert not response.get('exceptionDetails'), response.get('exceptionDetails')
        return response['result'].get('value')

async def _workflow(socket_url,url):
    async with websockets.connect(socket_url,origin='http://localhost') as socket:
        bridge=RealCDPBridge(socket)
        tools=BrowserTools(bridge)
        navigation = await tools.call('navigate_page', {'pageId': 1, 'url': url, 'includeSnapshot': False})
        assert bridge.url == url, navigation.lines
        snapshot=await tools.call('take_snapshot',{'pageId': 1})
        session=tools.pages.session(7)
        resolved=await tools.call('resolve_locator',{'pageId':1,'cssSelector':'#email'})
        assert resolved.structured_content['resolved_locator']['url']==url
        page_info=await tools.call('get_page_info',{'pageId':tools.pages.page_id_for(7)})
        assert page_info.structured_content['url']==url
        assert page_info.structured_content['origin']==urlsplit(url).scheme+'://'+urlsplit(url).netloc
        uid=lambda name:next(n.uid for n in session.nodes.values() if n.name==name)
        assert any(n.name=='Frame action' for n in session.nodes.values()), (session.frames, snapshot.lines)
        assert any(n.name=='Srcdoc action' for n in session.nodes.values()), (session.frames, snapshot.lines[0])
        assert any(n.name=='Blank action' for n in session.nodes.values())
        assert not any(n.name=='Opaque action' for n in session.nodes.values())
        assert 'inaccessible or policy-restricted frame was omitted' in snapshot.lines[0]
        context=(await tools.call('__monaw_action_context',{'tool_name':'inspect_element','arguments':{'pageId': 1, 'selector':'#email'}})).structured_content['browser_action_context']
        assert context['frame_origins'] and all(origin.startswith('http://127.0.0.1:') for origin in context['frame_origins'])
        assert context['unsupported_frames']
        origin_parts = urlsplit(url)
        origin = f"{origin_parts.scheme}://{origin_parts.netloc}"
        tools.require_authorization=True
        semantic_fill={"pageOrigin":origin,
            "locator":{"cssSelector":"#email", "origin":origin},
            "value":"semantic@example.test", "includeSnapshot":False}
        fill_context=(await tools.call('__monaw_action_context',{
            'tool_name':'fill','arguments':semantic_fill})).structured_content['browser_action_context']
        result=await tools.call('fill',{**semantic_fill,'__monaw_authorization':fill_context})
        assert result.action_outcome['status']=='verified', result.action_outcome
        assert result.structured_content['page_origin']==origin
        assert result.structured_content['target_locators'][0]['origin']==origin
        assert await bridge.evaluate("document.querySelector('#email').value")=="semantic@example.test"
        no_effect_locator={"pageOrigin":origin,
            "locator":{"role":"button", "name":"No effect", "origin":origin},
            "includeSnapshot":False,
            "expected_effect":{"type":"element_appeared", "selector":"#never", "timeout":0}}
        click_context=(await tools.call('__monaw_action_context',{
            'tool_name':'click','arguments':no_effect_locator})).structured_content['browser_action_context']
        result=await tools.call('click',{**no_effect_locator,'__monaw_authorization':click_context})
        assert result.action_outcome['action_executed'] is True
        assert result.structured_content['target_locators'][0]['role']=='button'
        presses=lambda:sum(m=='Input.dispatchMouseEvent' and p['type']=='mousePressed' for m,p in bridge.calls)
        count=presses()
        duplicate_locator={"pageOrigin":origin,
            "locator":{"role":"button", "name":"Duplicate", "origin":origin}, "includeSnapshot":False}
        with pytest.raises(ToolError,match='multiple'):
            await tools.call('click',duplicate_locator)
        wrong_origin={"pageOrigin":origin,
            "locator":{"role":"button", "name":"No effect", "origin":"https://wrong.example"},
            "includeSnapshot":False}
        with pytest.raises(ToolError,match='origin'):
            await tools.call('click',wrong_origin)
        wrong_page_origin={"pageId":1, "pageOrigin":"https://wrong.example",
            "locator":{"role":"button", "name":"No effect", "origin":origin}, "includeSnapshot":False}
        with pytest.raises(ToolError,match='pageOrigin'):
            await tools.call('click',wrong_page_origin)
        assert presses()==count
        tools.require_authorization=False
        result=await tools.call('click',{'pageId':1,'uid':uid('Srcdoc action'),'expected_effect':{'type':'element_appeared','selector':'body[data-srcdoc="clicked"]'}})
        assert result.action_outcome['status']=='verified'
        result=await tools.call('click',{'pageId': 1, 'uid':uid('Frame action'),'expected_effect':{'type':'element_appeared','selector':'#frameclicked'}})
        assert result.action_outcome['status']=='verified'
        with pytest.raises(ToolError,match='multiple'):
            await tools.call('inspect_element',{'pageId': 1, 'selector':'button'})
        stale=uid('Duplicate')
        await bridge.evaluate("document.querySelector('#duplicate').outerHTML='<button id=duplicate>Different target</button>'")
        presses=lambda:sum(m=='Input.dispatchMouseEvent' and p['type']=='mousePressed' for m,p in bridge.calls)
        count=presses()
        with pytest.raises(ToolError,match='stale_element|no longer exists|replaced|node'):
            await tools.call('click',{'pageId': 1, 'uid':stale})
        assert presses()==count
        await tools.call('take_snapshot',{'pageId': 1})
        result=await tools.call('fill',{'pageId': 1, 'uid':uid('Email'),'value':'fixture@example.test',
            'expected_effect':{'type':'value_equals','selector':'#email','value':'fixture@example.test'}})
        assert result.action_outcome['status']=='verified'
        # Without an expected_effect, fills are read back with a fixed query.
        result=await tools.call('fill',{'pageId': 1, 'uid':uid('Email'),'value':'second@example.test','includeSnapshot':False})
        assert result.action_outcome['status']=='verified', result.action_outcome
        assert result.action_outcome['verification']['automatic'] is True
        result=await tools.call('fill',{'pageId': 1, 'uid':uid('Upper field'),'value':'abc','includeSnapshot':False})
        assert result.action_outcome['status']=='failed', result.action_outcome
        assert result.action_outcome['verification']['fields']==[{'uid':uid('Upper field'),'passed':False,'observed':'ABC'}]
        result=await tools.call('fill',{'pageId': 1, 'uid':uid('Secret field'),'value':'not-read-back','includeSnapshot':False})
        assert result.action_outcome['status']=='executed' and result.action_outcome['verification']['passed'] is None
        assert 'not-read-back' not in json.dumps(result.action_outcome)
        result=await tools.call('fill_form',{'pageId': 1, 'elements':[{'uid':uid('Email'),'value':'third@example.test'},{'uid':uid('Upper field'),'value':'XYZ'}],'includeSnapshot':False})
        assert result.action_outcome['status']=='verified', result.action_outcome
        result=await tools.call('click',{'pageId': 1, 'uid':uid('Save draft'),'expected_effect':{'type':'url_equals','value':url+'done'}})
        assert result.action_outcome['status']=='verified'
        assert await bridge.evaluate('window.sent')==1 and session.same_document>0
        result=await tools.call('click',{'pageId': 1, 'uid':uid('No effect'),'expected_effect':{'type':'element_appeared','selector':'#never','timeout':0}})
        assert result.action_outcome['status']=='failed' and result.action_outcome['action_executed']
        assert result.action_outcome['recovery']['retry_allowed'] is False
        screenshot=await tools.call('take_screenshot',{'pageId': 1})
        binding=screenshot.structured_content['visual_binding']
        assert binding['image_width']>0 and binding['viewport_width']>0
        point=await bridge.evaluate("(()=>{const r=document.querySelector('#noeffect').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")
        visual={'screenshot_id':binding['screenshot_id'],**point}
        await bridge.evaluate("document.querySelector('#noeffect').setAttribute('data-revision','new')")
        with pytest.raises(ToolError,match='unsafe_visual_fallback'):
            await tools.call('click',{'pageId': 1, 'visual_target':visual})
        screenshot=await tools.call('take_screenshot',{'pageId': 1})
        visual['screenshot_id']=screenshot.structured_content['visual_binding']['screenshot_id']
        result=await tools.call('click',{'pageId': 1, 'visual_target':visual,'includeSnapshot':False})
        assert result.action_outcome['status']=='executed'
        with pytest.raises(ToolError,match='unsafe_visual_fallback'):
            await tools.call('click',{'pageId': 1, 'visual_target':visual})
        result=await tools.call('click',{'pageId': 1, 'uid':uid('Show dialog'),'expected_effect':{'type':'dialog_opened'}})
        assert result.action_outcome['status']=='verified'
        await tools.call('handle_dialog',{'pageId': 1, 'action':'dismiss','includeSnapshot':False})
        tools.require_authorization=True
        args={'pageId': 1, 'uid':uid('No effect'),'includeSnapshot':False}
        with pytest.raises(ToolError,match='authorization'):
            await tools.call('click',args)
        context=(await tools.call('__monaw_action_context',{'tool_name':'click','arguments':args})).structured_content['browser_action_context']
        result=await tools.call('click',{**args,'__monaw_authorization':{**context,'action_id':'real-browser-action'}})
        assert result.action_outcome['action_id']=='real-browser-action'
        with pytest.raises(ToolError,match='already consumed'):
            await tools.call('click',{**args,'__monaw_authorization':context})
        context=(await tools.call('__monaw_action_context',{'tool_name':'click','arguments':args})).structured_content['browser_action_context']
        await bridge.evaluate("document.querySelector('#noeffect').setAttribute('data-destination','changed')")
        with pytest.raises(ToolError,match='context changed'):
            await tools.call('click',{**args,'__monaw_authorization':context})
        tools.require_authorization=False
        await tools.call('navigate_page',{'pageId': 1, 'url':url,'includeSnapshot':False})
        await tools.call('take_snapshot',{'pageId': 1})
        tools.require_authorization=True
        args={'pageId': 1, 'elements':[{'uid':uid('First field'),'value':'one'},{'uid':uid('Second field'),'value':'two'}],
              'includeSnapshot':False,'expected_effect':{'type':'value_equals','selector':'#second','value':'two'}}
        context=(await tools.call('__monaw_action_context',{'tool_name':'fill_form','arguments':args})).structured_content['browser_action_context']
        result=await tools.call('fill_form',{**args,'__monaw_authorization':context})
        assert result.action_outcome['status']=='verified'
        assert await bridge.evaluate('document.querySelector("#first").value')=='one'
        # Main-world getters can lie while native form submission still uses
        # real DOM attributes. Trusted fixed queries must use isolated wrappers.
        await bridge.evaluate("""(() => {
          const button=document.querySelector('form button'), form=button.form;
          for (const name of ['action','method','elements']) {
            const field=document.createElement('input'); field.type='hidden'; field.name=name; field.value='clobber'; form.appendChild(field);
          }
          window.hostileFactsRead=0;
          const lie=value => ({configurable:true,get(){window.hostileFactsRead++;return value;}});
          Object.defineProperty(button,'type',lie('button'));
          Object.defineProperty(button,'formAction',lie('https://false-destination.invalid/'));
          Object.defineProperty(button,'formMethod',lie('get'));
          Object.defineProperty(HTMLFormElement.prototype,'action',lie('https://false-destination.invalid/'));
          Object.defineProperty(HTMLFormElement.prototype,'method',lie('get'));
        })()""")
        click_args={'pageId': 1, 'uid':uid('Submit locally'),'includeSnapshot':False}
        guarded=(await tools.call('__monaw_action_context',{'tool_name':'click','arguments':click_args})).structured_content['browser_action_context']
        assert guarded['side_effect']=='external_mutation' and guarded['destination']==url+'override'
        assert guarded['target']['type']=='submit' and guarded['target']['form_method']=='post'
        assert await bridge.evaluate('window.hostileFactsRead')==0
        text_uid=next(n.uid for n in session.nodes.values() if n.role=='StaticText' and n.name=='Submit locally')
        nested=(await tools.call('__monaw_action_context',{'tool_name':'click','arguments':{'pageId': 1, 'uid':text_uid}})).structured_content['browser_action_context']
        assert nested['side_effect']=='external_mutation' and nested['destination']==url+'override'
        await bridge.evaluate('document.querySelector("#first").focus()')
        args={'pageId': 1, 'key':'Enter','includeSnapshot':False,'expected_effect':{'type':'url_equals','value':url+'override'}}
        context=(await tools.call('__monaw_action_context',{'tool_name':'press_key','arguments':args})).structured_content['browser_action_context']
        assert context['destination']==url+'override' and context['side_effect']=='external_mutation'
        assert await bridge.evaluate('window.hostileFactsRead')==0
        result=await tools.call('press_key',{**args,'__monaw_authorization':context})
        assert result.action_outcome['status']=='verified',result.action_outcome
        assert await bridge.evaluate('document.querySelector("#submitted").textContent')=='Submission received'
        bridge.reader.cancel()
        await asyncio.gather(bridge.reader,return_exceptions=True)

def test_real_chrome_main_workflow_and_exact_runtime_binding(tmp_path):
    with isolated_chrome(tmp_path) as (socket_url,url):
        asyncio.run(_workflow(socket_url,url))


def test_real_chrome_live_frame_is_memory_only_and_phantom_scoped(tmp_path):
    async def capture(socket_url, url):
        async with websockets.connect(socket_url, origin='http://localhost') as socket:
            bridge = RealCDPBridge(socket)
            bridge.phantom = True
            tools = BrowserTools(bridge)
            await tools.call('navigate_page', {'pageId': 1, 'url': url, 'includeSnapshot': False})
            tools.require_authorization = True
            page_id = tools.pages.page_id_for(7)
            args = {'pageId': page_id}
            context = (await tools.call('__monaw_action_context', {
                'tool_name': 'capture_live_frame', 'arguments': args,
            })).structured_content['browser_action_context']
            output = await tools.call('capture_live_frame', {**args, '__monaw_authorization': {
                **context, 'action_id': 'live-frame-test'}})
            image = output.structured_content['image_base64']
            assert output.structured_content['page_id'] == page_id
            parts = urlsplit(url)
            assert output.structured_content['page_origin'] == parts.scheme + '://' + parts.netloc
            assert output.structured_content['mime_type'] == 'image/jpeg'
            assert image and len(image) > 100
            assert not any(method == 'tabs.activate' for method, _ in bridge.calls)
            assert not any(method == 'Page.bringToFront' for method, _ in bridge.calls)
            bridge.reader.cancel()
            await asyncio.gather(bridge.reader, return_exceptions=True)

    with isolated_chrome(tmp_path) as (socket_url, url):
        asyncio.run(capture(socket_url, url))


def test_real_chrome_phantom_wheel_scrolls_without_window_activation(tmp_path):
    async def scroll(socket_url, url):
        async with websockets.connect(socket_url, origin='http://localhost') as socket:
            bridge = RealCDPBridge(socket)
            bridge.phantom = True
            tools = BrowserTools(bridge)
            await tools.call('navigate_page', {'pageId': 1, 'url': url, 'includeSnapshot': False})
            await bridge.evaluate("document.body.style.height='5000px'")
            tools.require_authorization = True
            args = {'pageId': 1, 'deltaY': 600, 'includeSnapshot': False}
            context = (await tools.call('__monaw_action_context', {'tool_name': 'scroll', 'arguments': args})).structured_content['browser_action_context']
            assert context['side_effect'] == 'unknown'
            output = await tools.call('scroll', {**args, '__monaw_authorization': {**context, 'action_id': 'wheel-test'}})
            assert output.action_outcome['action_executed'] is True
            for _ in range(20):
                if await bridge.evaluate('window.scrollY') > 0:
                    break
                await asyncio.sleep(.05)
            assert await bridge.evaluate('window.scrollY') > 0
            wheel = [args for method, args in bridge.calls if method == 'Input.dispatchMouseEvent' and args.get('type') == 'mouseWheel']
            assert len(wheel) == 1 and wheel[0]['deltaY'] == 600
            assert not any(method in {'tabs.activate', 'Page.bringToFront'} for method, _ in bridge.calls)
            bridge.reader.cancel()
            await asyncio.gather(bridge.reader, return_exceptions=True)
    with isolated_chrome(tmp_path) as (socket_url, url):
        asyncio.run(scroll(socket_url, url))


def test_real_chrome_live_frame_callback_uses_registry_and_executor(tmp_path, monkeypatch):
    async def capture(socket_url, url):
        from types import SimpleNamespace
        from app.agent.tests.test_browser_playbook_real_chrome import _ChromeExtensionBridge, _browser_websocket
        from app.agent.harness.tool_runner import ToolBatchRunner
        from app.agent.harness.tool_executor import ToolExecutor
        from app.agent.harness.tool_policy import ToolPolicy
        from app.agent.iteration_budget import IterationBudget
        from app.agent.tool_registry import ToolRegistry
        from app.agent.settings_store import MCPServerConfig
        from app.skills.mcp_bridge.registry import build_tool_entries
        from app.skills.browser_use.extension.tools_schema import TOOL_DEFINITIONS

        async with websockets.connect(_browser_websocket(socket_url), origin='http://localhost') as socket:
            bridge = _ChromeExtensionBridge(socket)
            bridge.calls = []
            original_send = bridge._send
            async def tracked_send(method, *args, **kwargs):
                bridge.calls.append(method)
                return await original_send(method, *args, **kwargs)
            bridge._send = tracked_send
            tools = BrowserTools(bridge)
            opened = await tools.call('new_page', {'url': url, 'phantom': True, 'includeSnapshot': False})
            loop = asyncio.get_running_loop()

            class Manager:
                cfg = MCPServerConfig(name='chrome-devtools', command='isolated-fixture')
                def call_tool_sync(self, name, arguments):
                    future = asyncio.run_coroutine_threadsafe(tools.call(name, arguments), loop)
                    output = future.result(timeout=20)
                    structured = dict(output.structured_content)
                    if output.action_outcome is not None:
                        structured['action_outcome'] = output.action_outcome
                    return json.dumps({'status':'ok', 'structured_content':structured, 'is_error':output.is_error})

            manager = Manager()
            definition = next(item for item in TOOL_DEFINITIONS if item['name'] == 'capture_live_frame')
            entries = build_tool_entries(manager.cfg, manager, [SimpleNamespace(
                name='capture_live_frame', description=definition['description'], inputSchema=definition['inputSchema'],
                annotations=SimpleNamespace(readOnlyHint=True),
            )])
            assert entries[0]['visible_to_model'] is False
            runner = object.__new__(ToolBatchRunner)
            runner.lifecycle = SimpleNamespace(outcome=None, pause_requested=False,
                durable_run=SimpleNamespace(run_id='run-browser-preview'))
            runner._browser_capture_lock = asyncio.Lock()
            runner.registry = ToolRegistry(entries)
            runner.policy = ToolPolicy(max_identical_calls=20)
            runner.executor = ToolExecutor()
            runner.budget = IterationBudget(10)
            operation_args = []
            monkeypatch.setattr('app.agent.durable.operation_execution.prepare_tool_operation',
                                lambda *_a, **kw: operation_args.append(kw) or None)
            try:
                runner._register_browser_live_capture(opened.structured_content['page_id'],
                    opened.structured_content['page_origin'], 'run-browser-preview')
                frame = await runner.lifecycle.capture_browser_frame()
                assert frame['available'] is True
                assert frame['capture_mode'] == 'browser_live'
                assert frame['freshness'] == 'live'
                assert frame['image_base64'] and frame['mime_type'] == 'image/jpeg'
                assert opened.structured_content['page_origin'] in frame['activity']
                assert 'Page.bringToFront' not in bridge.calls
                assert operation_args[0]['trusted_builtin'] is True
                from app.agent.durable.operation_policy import classify_tool
                name = 'mcp__chrome-devtools__capture_live_frame'
                assert classify_tool(name, trusted_builtin=True).effect_class == 'read_only'
                assert classify_tool(name, trusted_builtin=False).effect_class == 'opaque_effect'
            finally:
                runner.executor.shutdown()
                bridge.reader.cancel()
                await asyncio.gather(bridge.reader, return_exceptions=True)

    with isolated_chrome(tmp_path) as (socket_url, url):
        asyncio.run(capture(socket_url, url))
