import os,re,json,time,subprocess,tempfile,shutil
from pathlib import Path
build=Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(dir=build) as temp:
    root=Path(temp)
    pkg=root/'synosimpleusbmirror'
    shutil.copytree(build/'payload',pkg/'target')
    shutil.copytree(build/'spk/scripts',pkg/'scripts')
    (pkg/'var').mkdir()
    mock=root/'tools'
    mock.mkdir()
    def exe(name, script):
        p=mock/name
        p.write_text('#!/bin/bash\n'+script+'\n')
        p.chmod(0o755)
    exe('authenticate','[[ "$HTTP_COOKIE" == admin && "$HTTP_X_SYNO_TOKEN" == test+token && "$QUERY_STRING" == SynoToken=test%2Btoken && "$REQUEST_METHOD" == GET && "$CONTENT_LENGTH" == 0 ]] && echo admin')
    exe('id','echo administrators')
    exe('notify','printf "%s\\n" "$*" >> "$TEST_ROOT/notify"')
    exe('system-log','printf "%s\\n" "$*" >> "$TEST_ROOT/system-log"')
    exe('sync', 'echo flush >> "$TEST_ROOT/flush"; [[ "$TEST_CASE" != flush-error ]]')
    exe('rsync','''
printf '%s\\t%s\\t%s\\n' "$TEST_CASE" "$PWD" "$*" >> "$TEST_ROOT/calls"
if [[ " $* " == *' --delete-after '* ]]; then
    rm -f obsolete.txt
else
    if [[ "$TEST_CASE" == slow ]]; then touch "$TEST_ROOT/rsync-started"; sleep 2; fi
    if [[ "$TEST_CASE" == fail ]]; then exit 23; fi
    if [[ "$TEST_CASE" == disconnect ]]; then rm -- ../.drvky-mirror-*; fi
    printf '%s\\n' copied > copied.txt
fi
''')
    for f in [*(pkg/'target/bin').iterdir(),*(pkg/'scripts').iterdir(),*(pkg/'target/ui').glob('*.cgi'),pkg/'target/lib/common.sh']:
        s=f.read_text()
        for a,b in {
            '/var/packages/synosimpleusbmirror':str(pkg),
            '/usr/syno/synoman/webman/modules/authenticate.cgi':str(mock/'authenticate'),
            '/proc/self/mountinfo':str(root/'mountinfo'),
            '/usr/bin/id ':str(mock/'id')+' ',
            '/usr/syno/bin/synodsmnotify':str(mock/'notify'),
            '/usr/syno/bin/synologset1':str(mock/'system-log'),
            'PATH=/usr/bin:':f'PATH={mock}:/usr/bin:',
            '^/volume':f'^{root}/volume',
            'in /volume':f'in {root}/volume',
        }.items(): s=s.replace(a,b)
        f.write_text(s)
    src=root/'volume1/Pictures'
    src.mkdir(parents=True)
    alias=src.with_name('LinkedShare')
    alias.symlink_to(src, target_is_directory=True)
    usb=root/'volumeUSB1/usbshare'
    usb.mkdir(parents=True)
    mounts=root/'mountinfo'
    entry=f'35 23 8:1 / {usb} rw - ext4 /dev/test rw\n'
    mounts.write_text(entry)
    state=pkg/'var/mirror'
    env=os.environ|{'TEST_ROOT':str(root)}
    life=pkg/'scripts/start-stop-status'
    def script(p,*args,code=0,**e):
        c=subprocess.run([p,*args],env=env|e,capture_output=True,timeout=12)
        assert c.returncode==code,(p,args,c.stdout,c.stderr)
        return c.stdout
    def call(action, *, method='GET', arg='', body='', code=200, test='', authorized=True, token='test+token'):
        data=body.encode()
        c=subprocess.run([pkg/'target/ui/api.cgi'],input=data,capture_output=True,timeout=5,env=env|{
            'REQUEST_METHOD':method,'QUERY_STRING':action+('='+arg if arg else ''),
            'HTTP_X_USB_MIRROR_REQUEST':'1','HTTP_SEC_FETCH_SITE':'same-origin',
            'HTTP_COOKIE':'admin' if authorized else 'anon','HTTP_X_SYNO_TOKEN':token,'CONTENT_LENGTH':str(len(data)),
            'CONTENT_TYPE':'text/plain','TEST_CASE':test})
        assert c.returncode==0,(action,c.stdout,c.stderr)
        h,b=c.stdout.split(b'\r\n\r\n',1)
        assert h.startswith(f'Status: {code} '.encode()),(action,h,b,c.stderr)
        return b.decode()
    def jobs(): return {j['id']:j for j in json.loads(call('list'))['jobs']}
    def drive_state(id):
        job = jobs()[id]
        return job['driveFound'], job['driveCompleted']
    def history(id):
        job = jobs()[id]
        return job['lastStarted'], job['lastSuccess']
    def wait(id,status):
        end=time.monotonic()+9
        while time.monotonic() < end:
            if jobs()[id]['status']==status: return
            time.sleep(.04)
        raise AssertionError((id,status,jobs(),call('log',arg=id)))
    def save(name,key,arg=''):
        return call('save',arg=arg,method='POST',body=f'{name}\n{key}\n{src}').strip()
    def mark(id):
        call('marker',arg=id,method='POST',body=str(usb))
    def start(id,test=''):
        call('start',arg=id,method='POST',code=202,test=test)
    script(pkg/'scripts/preinst')
    script(life,'prestart')
    script(life,'start')
    assert jobs()=={}
    call('list',authorized=False,code=401)
    call('list',token='',code=401)
    choices=json.loads(call('choices'))
    assert choices=={'sources':[{'path':str(alias),'readable':False},{'path':str(src),'readable':True}],'drives':[str(usb)]},choices
    k1,k2=[call('key').strip() for _ in range(2)]
    assert k1!=k2 and all(re.fullmatch('[a-z0-9]{32}',k) for k in (k1,k2))
    call('save',method='POST',body=f'Test\n{k1.upper()}\n{src}',code=400)
    id1,id2=save('Test job one',k1),save('Test job two',k2)
    assert save('Updated test job',k1,id1)==id1
    assert jobs()[id1]['name']=='Updated test job'
    assert history(id1) == ('', '')
    assert drive_state(id1) == (False, '')
    legacy = state/'jobs'/id2
    (legacy/'status').write_text('success\n2000-01-01 00:01:00\n')
    (legacy/'last.log').write_text('[2000-01-01 00:00:00] Test job two\n')
    assert history(id2) == ('2000-01-01 00:00:00', '2000-01-01 00:01:00')
    (legacy/'status').unlink()
    (legacy/'last.log').unlink()
    mark(id1)
    mark(id2)
    assert (usb/f'.drvky-mirror-{k1}').read_bytes()==b''
    assert drive_state(id1) == (True, '')
    mounts.write_text(entry.replace(str(usb), str(usb)+'2'))
    assert json.loads(call('choices'))['drives']==[]
    call('marker',arg=id1,method='POST',body=str(usb),code=400)
    mounts.write_text(entry)
    print('OK: empty job list, authentication, key validation, sources, two jobs and markers',flush=True)
    (usb/'Pictures').mkdir()
    obsolete=usb/'Pictures/obsolete.txt'
    obsolete.touch()
    start(id1,'slow')
    for _ in range(150):
        if (root/'rsync-started').exists():break
        time.sleep(.02)
    assert (root/'rsync-started').exists(), call('log',arg=id1)
    assert jobs()[id1]['status']=='running'
    assert 'Waiting for the USB drive lock' in call('log',arg=id1)
    start(id2)
    wait(id2,'waiting')
    queued_start, queued_success = history(id2)
    assert re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}', queued_start)
    assert queued_success == ''
    call('delete',method='POST',arg=id1,code=409)
    script(life,'prestop',code=1)
    wait(id1,'success')
    wait(id2,'success')
    assert not obsolete.exists()
    finish1=usb/f'.finish-mirror-{k1}.txt'
    finish2=usb/f'.finish-mirror-{k2}.txt'
    assert all(re.fullmatch(r'\d{4}(?:-\d{2}){5}\n',f.read_text()) for f in (finish1,finish2))
    start1, success1 = history(id1)
    assert start1 and success1 >= start1
    assert history(id2)[0] == queued_start
    _, drive_finished = drive_state(id1)
    assert drive_finished.replace(' ', '-').replace(':', '-') == finish1.read_text().strip()
    finish1.write_text('2000-02-29-12-34-56\n')
    assert drive_state(id1) == (True, '2000-02-29 12:34:56')
    assert history(id1) == (start1, success1)
    mounts.write_text('')
    assert drive_state(id1) == (False, '')
    assert history(id1) == (start1, success1)
    mounts.write_text(entry)
    finish1.write_text('prior result\n')
    assert drive_state(id1) == (True, '')
    assert (root/'flush').read_text().splitlines()==['flush','flush','flush','flush']
    assert (usb/'Pictures/copied.txt').exists()
    assert not (usb/'Updated test job').exists()
    logs=[log for key in (k1,k2) for log in (usb/f'.mirror-log-{key}').glob('*.log')]
    assert len(logs)==2 and all(re.fullmatch(r'\d{4}(?:-\d{2}){5}\.log', p.name) for p in logs)
    assert all('Copy pass finished (exit 0)' in p.read_text() for p in logs)
    assert [l.split('\t')[0] for l in (root/'calls').read_text().splitlines()]==['slow','slow','','']
    print('OK: live log, status and serialized runs sharing one USB partition',flush=True)
    obsolete.touch()
    start(id1,'fail')
    wait(id1,'error')
    assert obsolete.exists() and finish1.read_text()=='prior result\n'
    assert history(id1)[1] == success1
    assert 'sys err 0x11100000 SynoSimpleUSBMirror ERROR: Backup failed' in (root/'system-log').read_text()
    start(id1,'disconnect')
    wait(id1,'error')
    assert obsolete.exists()
    mark(id1)
    script(pkg/'target/bin/run-backup','scheduled',id1)
    assert jobs()[id1]['status']=='success'
    scheduled_start, scheduled_success = history(id1)
    assert scheduled_start and scheduled_success >= scheduled_start
    assert re.fullmatch(r'\d{4}(?:-\d{2}){5}\n',finish1.read_text())
    last_success=finish1.read_bytes()
    assert not obsolete.exists()
    assert 'notification:success' in (root/'notify').read_text()
    start(id1,'flush-error')
    wait(id1,'error')
    assert 'Could not flush pending writes' in call('log',arg=id1)
    assert finish1.read_bytes()==last_success
    assert history(id1)[1] == scheduled_success
    print('OK: copy errors and missing key files prevent deletion, and scheduled runs work',flush=True)
    mark(id2)
    (root/'rsync-started').unlink(missing_ok=True)
    before=(root/'calls').read_text().splitlines()
    start(id1,'slow')
    for _ in range(150):
        if (root/'rsync-started').exists(): break
        time.sleep(.02)
    assert (root/'rsync-started').exists()
    start(id2)
    wait(id2,'waiting')
    worker=state/'jobs'/id2/'worker'
    for _ in range(100):
        if worker.exists(): break
        time.sleep(.02)
    assert worker.exists()
    call('stop',method='POST',arg=id2,code=202)
    wait(id2,'cancelled')
    assert jobs()[id1]['status']=='running'
    call('stop',method='POST',arg=id1,code=202)
    wait(id1,'cancelled')
    assert 'Backup cancelled.' in call('log',arg=id1)
    assert (root/'calls').read_text().splitlines()[len(before):][0].startswith('slow')
    assert len((root/'calls').read_text().splitlines()[len(before):])==1
    assert finish1.read_bytes()==last_success
    assert history(id1)[1] == scheduled_success
    assert jobs()[id2]['status']=='cancelled'
    errors=(root/'system-log').read_text().splitlines()
    assert sum('sys err 0x11100000 SynoSimpleUSBMirror ERROR: Backup cancelled' in line for line in errors)==2
    assert all(line.endswith('Exit 130)') for line in errors if 'Backup cancelled' in line)
    assert all(line.endswith('notification:success') for line in (root/'notify').read_text().splitlines())
    call('stop',method='POST',arg=id1,code=409)
    print('OK: cancelling running and queued jobs preserves the last successful completion marker',flush=True)
    (root/'rsync-started').unlink(missing_ok=True)
    automatic=subprocess.Popen([pkg/'target/bin/run-backup','scheduled',id1], env=env|{'TEST_CASE':'slow'})
    try:
        for _ in range(150):
            if (root/'rsync-started').exists():break
            time.sleep(.02)
        assert (root/'rsync-started').exists()
        call('stop',method='POST',arg=id1,code=202)
        assert automatic.wait(timeout=10)==130
        wait(id1,'cancelled')
        assert finish1.read_bytes()==last_success
    finally:
        if automatic.poll() is None: automatic.terminate(); automatic.wait(timeout=10)
    print('OK: scheduled jobs can be cancelled',flush=True)
    second=src.with_name('Documents')
    second.mkdir()
    call('save',method='POST',arg=id2,body=f'Two shares\n{k2}\n{src}\n{second}')
    start(id2,'slow')
    for index in (1,2):
        end=time.monotonic()+7
        while time.monotonic()<end:
            job=jobs()[id2]
            if job.get('currentSource')==index: break
            time.sleep(.05)
        else:
            raise AssertionError((index,job))
        assert job['status']=='running' and job['totalSources']==2
    wait(id2,'success')
    assert 'currentSource' not in jobs()[id2]
    print('OK: running status tracks both configured shares and clears after completion',flush=True)
    call('delete',method='POST',arg=id2)
    assert id2 not in jobs()
    assert (usb/'Pictures/copied.txt').exists()
    script(pkg/'scripts/preuninst',SYNOPKG_PKG_STATUS='UNINSTALL',wizard_delete_mirror_settings='false')
    assert (state/'jobs'/id1/'config').is_file()
    script(life,'start')
    script(pkg/'scripts/preuninst',SYNOPKG_PKG_STATUS='UNINSTALL',wizard_delete_mirror_settings='true')
    assert not (state/'jobs').exists()
    assert (usb/'Pictures/copied.txt').exists() and (usb/f'.drvky-mirror-{k1}').exists()
    assert script(pkg/'target/bin/run-backup','scheduled',id2,code=1)==b''
    print('OK: deletion and uninstall preserve USB data, and app data removal is optional',flush=True)
