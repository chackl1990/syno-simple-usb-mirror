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
    space=root/'space'
    space.write_text('65000 35000\n')
    exe('df','''
[[ "$1" == -Pk && "$2" == "$TEST_ROOT"/volumeUSB[12]/usbshare ]] || exit 1
read -r used free < "$TEST_ROOT/space" || exit 1
target=$2
if [[ "$used" == detached ]]; then target=/; used=99000; free=1000; fi
echo 'Filesystem 1024-blocks Used Available Capacity Mounted on'
# The rounded Use% must not determine either the warning or the displayed value.
echo "/dev/test 110000 $used $free 91% $target"
''')
    exe('sync','''
if [[ "$1" == --help ]]; then echo 'sync -f'; exit 0; fi
if [[ "$1" == -f ]]; then
    echo "$*" >> "$TEST_ROOT/syncfs"
    [[ "$TEST_CASE" != syncfs-error ]]
else
    echo flush >> "$TEST_ROOT/flush"
    if [[ "$TEST_CASE" == marker-flush-error && -e "$TEST_ROOT/first-flush" ]]; then exit 1; fi
    if [[ "$TEST_CASE" == marker-flush-error ]]; then touch "$TEST_ROOT/first-flush"; fi
    [[ "$TEST_CASE" != flush-error ]]
fi
''')
    exe('rsync','''
printf '%s\\t%s\\t%s\\n' "$TEST_CASE" "$PWD" "$*" >> "$TEST_ROOT/calls"
if [[ " $* " == *' --delete-after '* ]]; then
    rm -f obsolete.txt
else
    if [[ " $* " == *' --delete-before '* ]]; then rm -f obsolete.txt; fi
    if [[ "$TEST_CASE" == slow ]]; then touch "$TEST_ROOT/rsync-started"; sleep 2; fi
    if [[ "$TEST_CASE" == fail ]]; then exit 23; fi
    if [[ "$TEST_CASE" == disconnect ]]; then rm -- ../.drvky-mirror-*; fi
    printf '%s\\n' copied > copied.txt
fi
''')
    # Model a USB partition and privileged DSM operations entirely inside the fixture.
    node=root/'dev/test'
    node.parent.mkdir()
    node.touch()
    disk=root/'usb1/port/block/disk'
    partition=disk/'test'
    partition.mkdir(parents=True)
    (partition/'partition').write_text('1\n')
    (partition/'stat').write_text('0 0 1 0 0 0 2 0\n')
    (disk/'stat').write_text('0 0 1000 0 0 0 2000 0\n')
    (root/'devices').mkdir()
    (root/'devices/8:1').symlink_to(partition)
    exe('stat','if [[ "$2" == "%t:%T" ]]; then echo 8:1; else exec /usr/bin/stat "$@"; fi')
    exe('su','exec /bin/bash -c "$4"')
    exe('sleep','''
if [[ "$1" != 5 ]]; then exec /bin/sleep "$@"; fi
# Record the five-second wait without slowing every test down.
[[ "$PWD" == "$TEST_ROOT"/synosimpleusbmirror/var/mirror/jobs/* ]] || exit 1
[[ ! -e /proc/$$/fd/5 ]] || exit 1
if [[ -n "$TEST_FINISH" ]]; then
    cp "$TEST_FINISH" "$TEST_ROOT/marker-at-wait" || exit 1
    cp "$TEST_ROOT/flush" "$TEST_ROOT/flush-at-wait" || exit 1
fi
if [[ "$TEST_CASE" == slow-check ]]; then touch "$TEST_ROOT/waiting-for-check"; /bin/sleep 5; fi
''')
    exe('umount','''
echo "umount $*" >> "$TEST_ROOT/checks"
if [[ -n "$TEST_FINISH" ]]; then
    cp "$TEST_FINISH" "$TEST_ROOT/marker-at-umount" || exit 1
    cp "$TEST_ROOT/flush" "$TEST_ROOT/flush-at-umount" || exit 1
fi
[[ "$TEST_CASE" != busy ]] || exit 1
cp "$TEST_ROOT/mountinfo" "$TEST_ROOT/previous"
echo '1 1 0:1 / / rw - tmpfs tmpfs rw' > "$TEST_ROOT/mountinfo"
''')
    exe('mount','''
echo "mount $*" >> "$TEST_ROOT/checks"
[[ "$TEST_CASE" != mount-error ]] || exit 1
if [[ ",$4," == *,ro,* || "$TEST_CASE" == remount-ro ]]; then
    sed 's/ rw / ro /' "$TEST_ROOT/previous" > "$TEST_ROOT/mountinfo"
else
    sed 's/ ro / rw /' "$TEST_ROOT/previous" > "$TEST_ROOT/mountinfo"
fi
''')
    for tool in ('e2fsck','fsck.exfat','fsck.fat'):
        exe(tool,'''
[[ "${!#}" == "$TEST_ROOT/dev/test" ]] && ! grep -q ' 8:1 ' "$TEST_ROOT/mountinfo" || exit 8
echo "${0##*/} $*" >> "$TEST_ROOT/checks"
echo "Checking directory entries ($1)"
echo 'Diagnostic from stderr' >&2
echo 'DONE 0'
if [[ "$TEST_CASE" == check-error ]]; then exit 4; fi
if [[ "$TEST_CASE" == verify-error && "$1" == -n ]]; then exit 8; fi
if [[ "$TEST_CASE" == repair-error ]]; then exit 8; fi
if [[ "$TEST_CASE" == retry || "$TEST_CASE" == retry-old ]]; then
    if [[ "$1" == -y ]]; then exit 1; fi
    if ! grep -q '^fsck.exfat -y ' "$TEST_ROOT/checks"; then
        if [[ "$TEST_CASE" == retry-old ]]; then exit 1; fi
        exit 4
    fi
fi
if [[ "$TEST_CASE" == remounted && "$1" == -n ]]; then
    cp "$TEST_ROOT/previous" "$TEST_ROOT/mountinfo"
    exit 4
fi
if [[ "$TEST_CASE" == corrected && "$1" != -n ]]; then exit 1; fi
if [[ "$TEST_CASE" == slow-check ]]; then sleep 1; fi
exit 0
''')
    for f in [*(pkg/'target/bin').iterdir(),*(pkg/'scripts').iterdir(),*(pkg/'target/ui').glob('*.cgi'),*(pkg/'target/lib').glob('*.sh')]:
        f.chmod(0o755)
        s=f.read_text()
        for a,b in {
            '/var/packages/synosimpleusbmirror':str(pkg),
            '/usr/syno/synoman/webman/modules/authenticate.cgi':str(mock/'authenticate'),
            '/proc/self/mountinfo':str(root/'mountinfo'),
            '/proc/self/mounts':str(root/'mounts'),
            '/proc/[0-9]*/ns/mnt':str(root/'proc/[0-9]*/ns/mnt'),
            '/sys/dev/block/':str(root/'devices')+'/',
            '/sys/class/block/':str(disk)+'/',
            '^/dev/':f'^{root}/dev/',
            '-b "$node"':'-f "$node"',
            '$EUID == 0':'$EUID == '+str(os.geteuid()),
            'PATH=/usr/sbin:':f'PATH={mock}:/usr/sbin:',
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
    entry=f'35 23 8:1 / {usb} rw - ext4 {node} rw\n'
    mounts.write_text(entry)
    (root/'mounts').write_text(f'{node} {usb} ext4 rw,nosuid,nodev 0 0\n')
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
    io=jobs()[id1]['usbIO']
    assert (io['read'],io['written'],io['mount']) == (1000,2000,'35:8:1') and io['time']>0
    assert jobs()[id1]['spaceThreshold']==90
    assert jobs()[id1]['usbSpace']=={'usage':'65.0%','freeBytes':35000*1024,'overLimit':False}
    other=root/'volumeUSB2/usbshare'
    other.mkdir(parents=True)
    other_entry=entry.replace('35 23 8:1','36 23 8:2').replace(str(usb),str(other))
    mounts.write_text(entry+other_entry)
    assert jobs()[id1]['usbSpace']['usage']=='65.0%'
    mounts.write_text(entry)
    for measurement in ('', '0 0\n', 'invalid 555\n', 'detached 0\n'):
        space.write_text(measurement)
        assert 'usbSpace' not in jobs()[id1]
    space.write_text('65000 35000\n')
    mounts.write_text(entry.replace('8:1','0:44'))
    assert jobs()[id1]['usbIO']['read']==1000
    mounts.write_text('')
    assert 'usbIO' not in jobs()[id1] and 'usbSpace' not in jobs()[id1]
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
    assert (root/'syncfs').read_text().splitlines()==['-f .']*4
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
    assert call('edit',arg=id2).splitlines()[2]=='options=0,0,90'
    # Older jobs with no options or just the two flags retain the default threshold.
    (state/'jobs'/id2/'config').write_text(f'Legacy\n{k2}\n{src}\n')
    assert call('edit',arg=id2).splitlines()[2:] == ['options=0,0,90',str(src)]
    (state/'jobs'/id2/'config').write_text(f'Legacy\n{k2}\noptions=1,0\n{src}\n')
    assert call('edit',arg=id2).splitlines()[2:] == ['options=1,0,90',str(src)]
    assert jobs()[id2]['spaceThreshold']==90
    call('save',arg=id2,method='POST',body=f'Test\n{k2}\noptions=2,1\n{src}',code=400)
    for threshold in ('','0','-1','101','90.5','abc','08','1,2'):
        invalid=f'Test\n{k2}\noptions=1,0,{threshold}\n{src}'
        call('save',arg=id2,method='POST',body=invalid,code=400)
    call('prepare',arg=id2,method='POST',body=invalid,code=400)
    assert jobs()[id2]['spaceThreshold']==90
    first=f'Two shares\n{k2}\noptions=1,0,77\n{src}\n{second}'
    call('save',arg=id2,method='POST',body=first)
    assert call('edit',arg=id2).strip()==first
    before=(root/'calls').read_text().splitlines()
    obsolete.touch()
    (usb/'Documents/obsolete.txt').touch()
    start(id2,'fail')
    wait(id2,'error')
    after=(root/'calls').read_text().splitlines()[len(before):]
    assert len(after)==2 and all(' --delete-before ' in row for row in after)
    assert not obsolete.exists() and not (usb/'Documents/obsolete.txt').exists()
    start(id2,'syncfs-error')
    wait(id2,'error')
    assert 'Could not flush pending writes' in call('log',arg=id2)
    print('OK: USB counters, legacy defaults, delete-before per share and forced sync',flush=True)

    space.write_text('90000 10000\n')
    start(id1)
    wait(id1,'success')
    assert jobs()[id1]['usbSpace']=={'usage':'90.0%','freeBytes':10000*1024,'overLimit':False}
    assert 'warning' not in jobs()[id1] and 'WARNING' not in call('log',arg=id1)
    space.write_text('90001 9999\n')
    script(pkg/'target/bin/run-backup','scheduled',id1)
    job=jobs()[id1]
    assert job['status']=='warning' and job['warning']=='space' and job['lastSuccess']==job['updated']
    assert job['usbSpace']=={'usage':'>90%','freeBytes':9999*1024,'overLimit':True}
    assert job['warningThreshold']==90
    assert 'USB usage exceeds 90%' in call('log',arg=id1)
    warning=(root/'system-log').read_text().splitlines()[-1]
    assert warning.startswith('sys warn ') and '90%' in warning and 'repair' not in warning
    assert (root/'notify').read_text().splitlines()[-1].endswith('notification:space_warning')
    space.write_text('100000 0\n')
    assert jobs()[id1]['usbSpace']=={'usage':'100.0%','freeBytes':0,'overLimit':True}
    mounts.write_text('')
    assert jobs()[id1]['warning']=='space' and 'usbSpace' not in jobs()[id1]
    mounts.write_text(entry)
    space.write_text('')
    start(id1)
    wait(id1,'success')
    assert 'warning' not in jobs()[id1] and 'usbSpace' not in jobs()[id1]
    print('OK: usable space, strict 90% threshold, DSM warning, disconnect and missing readings',flush=True)

    def set_threshold(limit):
        body=f'Updated test job\n{k1}\noptions=0,0,{limit}\n{src}'
        call('save',arg=id1,method='POST',body=body)
        assert call('edit',arg=id1).strip()==body
    set_threshold(1)
    assert jobs()[id1]['spaceThreshold']==1
    set_threshold(75)
    space.write_text('75000 25000\n')
    script(pkg/'target/bin/run-backup','scheduled',id1)
    assert jobs()[id1]['status']=='success'
    space.write_text('75001 24999\n')
    start(id1)
    wait(id1,'warning')
    rows=jobs()
    assert rows[id1]['warningThreshold']==75 and rows[id1]['usbSpace']['usage']=='>75%'
    assert rows[id1]['usbSpace']['overLimit'] and not rows[id2]['usbSpace']['overLimit']
    assert rows[id2]['spaceThreshold']==77 and rows[id2]['usbSpace']['usage']=='75.0%'
    assert 'USB usage exceeds 75%' in call('log',arg=id1)
    assert 'USB usage exceeds 75%' in (root/'system-log').read_text().splitlines()[-1]
    set_threshold(100)
    space.write_text('100000 0\n')
    row=jobs()[id1]
    assert row['warningThreshold']==75 and not row['usbSpace']['overLimit']
    # A previous RC5 warning still refers to 90%, even after changing the setting.
    previous=state/'jobs'/id1/'status'
    previous.write_text(''.join(previous.read_text().splitlines(True)[:5]))
    assert jobs()[id1]['warningThreshold']==90
    script(pkg/'target/bin/run-backup','scheduled',id1)
    assert jobs()[id1]['status']=='success' and 'warningThreshold' not in jobs()[id1]
    space.write_text('65000 35000\n')
    print('OK: per-job thresholds, strict comparisons, validation and historical warnings',flush=True)

    checkjob=f'Check\n{k2}\noptions=0,1,84\n{src}'
    assert call('prepare',method='POST',arg=id2,body=checkjob).strip()==id2
    assert call('edit',arg=id2).strip()==first
    call('save',method='POST',arg=id2,body=checkjob)
    assert jobs()[id2]['checkUsb'] and call('edit',arg=id2).strip()==checkjob
    call('start',method='POST',arg=id2,code=409)
    checked=pkg/'target/lib/check-usb-v3.sh'
    previous_check=pkg/'target/lib/check-usb-v2.sh'
    legacy_check=pkg/'target/lib/check-usb.sh'
    checks=root/'checks'
    def check_run(fs='ext4',case='',code=0,helper=checked,warning=False):
        mounts.write_text(entry.replace('ext4',fs))
        (root/'mounts').write_text(f'{node} {usb} {fs} rw,nosuid,nodev 0 0\n')
        checks.write_text('')
        flushes=(root/'flush').read_text()
        (root/'marker-at-umount').unlink(missing_ok=True)
        (root/'marker-at-wait').unlink(missing_ok=True)
        script(helper,id2,k2,TEST_CASE=case,code=code,TEST_FINISH=str(finish2))
        expected='warning' if warning else 'success' if code==0 else 'error'
        assert jobs()[id2]['status']==expected,call('log',arg=id2)
        if case in ('fail','flush-error','marker-flush-error'):
            assert not (root/'marker-at-wait').exists()
        else:
            assert (root/'flush-at-wait').read_text()==flushes+'flush\nflush\n'
            assert (root/'marker-at-wait').read_bytes()==finish2.read_bytes()
        if checks.read_text().startswith('umount '):
            assert (root/'flush-at-umount').read_text()==flushes+'flush\nflush\n'
            assert (root/'marker-at-umount').read_bytes()==finish2.read_bytes()
            assert re.fullmatch(r'\d{4}(?:-\d{2}){5}\n',finish2.read_text())
            log=call('log',arg=id2)
            assert log.index('completion marker were flushed') < log.index('USB file system check')
            assert 'USB log unavailable' not in log
        assert not any(term in usb_log() for term in ('USB file system check', 'check completed',
            'Diagnostic from stderr', 'Running fsck', 'repair skipped', 'remounted', 'previous checker'))
        return checks.read_text().splitlines()
    def usb_log():
        path=call('log',arg=id2).split('USB log: ')[1].splitlines()[0]
        return Path(path).read_text()
    for helper in (legacy_check,previous_check):
        check_run(helper=helper)
        assert 'USB ext4 check completed' in call('log',arg=id2)
        assert 'Actions → Edit' in call('log',arg=id2)
    # Use an absent command name so a checker on the test host cannot be used.
    missing=mock/'check-missing'
    missing.write_text(checked.read_text().replace('tool=fsck.exfat', 'tool=fsck.exfat-unavailable')
                       .replace('available exfatfsck','available exfatfsck-unavailable'))
    missing.chmod(0o755)
    finish2.write_text('prior result\n')
    assert check_run('exfat',helper=missing,warning=True)==[]
    assert 'fsck.exfat-unavailable' in call('log',arg=id2) and 'WARNING' not in usb_log()
    assert finish2.read_text()!='prior result\n' and history(id2)[1]==jobs()[id2]['updated']
    assert (root/'system-log').read_text().splitlines()[-1].startswith('sys warn ')
    assert (root/'notify').read_text().splitlines()[-1].endswith('notification:warning')
    assert jobs()[id2]['warning']=='check'
    # RC4 status records had four lines and only one possible warning.
    status=state/'jobs'/id2/'status'
    status.write_text(''.join(status.read_text().splitlines(True)[:4]))
    assert jobs()[id2]['warning']=='check'
    space.write_text('85200 14800\n')
    assert check_run('exfat',helper=missing,warning=True)==[]
    assert jobs()[id2]['warning']=='both' and jobs()[id2]['warningThreshold']==84
    for log in (call('log',arg=id2),(root/'system-log').read_text().splitlines()[-1]):
        assert '85.2%' in log and '84%' in log and 'skipped' in log, log
    assert '85.2%' in usb_log() and 'skipped' not in usb_log()
    assert usb_log().startswith('Start: ') and usb_log().index('Copy pass finished') < usb_log().index('85.2%')
    assert (root/'notify').read_text().splitlines()[-1].endswith('notification:combined_warning')
    check_run(warning=True)
    assert jobs()[id2]['warning']=='space' and '85.2%' in usb_log()
    assert call('log',arg=id2).index('85.2%') < call('log',arg=id2).index('USB ext4 check completed')
    space.write_text('65000 35000\n')
    for helper in (legacy_check,previous_check,checked):
        assert check_run('ntfs',helper=helper,warning=True)==[]
        assert 'WARNING' in call('log',arg=id2) and 'ntfs' not in usb_log()
    for fs,command in [('ext4','e2fsck -f -p'),('exfat','fsck.exfat -a'),('vfat','fsck.fat -a')]:
        ops=check_run(fs,'corrected')
        assert ops[:2]==[f'umount {usb}',f'{command} {node}'],ops
        assert ops[-1]==f'mount -t {fs} -o rw,nosuid,nodev {node} {usb}',ops
        log=call('log',arg=id2)
        assert 'USB '+fs+' check completed' in log and 'Actions → Edit' not in log
        assert 'Checking directory entries' in log and 'Diagnostic from stderr' in log
        assert 'DONE 0' in log and 'exited with code 1' in log
        if fs!='ext4': assert 'Checking directory entries (-n)' in log
        assert not any(' -y ' in op for op in ops)
    print('OK: missing tools, legacy DSM tasks, marker flushed before unmount, NAS-only repair logs',flush=True)
    def exfat_flags(case,code=0):
        ops=check_run('exfat',case,code)
        return [s.split()[1] for s in ops if s.startswith('fsck.exfat ')]
    assert exfat_flags('clean')==['-a','-n']
    for case in ('retry','retry-old'):
        assert exfat_flags(case)==['-a','-n','-y','-n']
        assert 'Read-only verification passed' in call('log',arg=id2)
        assert 'mounted read-write' in call('log',arg=id2)
    assert exfat_flags('check-error',1)==['-a','-n','-y','-n']
    assert 'remounted read-only' in call('log',arg=id2)
    assert ' -o ro,nosuid,nodev ' in checks.read_text()
    assert exfat_flags('repair-error',1)==['-a']
    assert exfat_flags('verify-error',1)==['-a','-n']
    assert exfat_flags('remounted',1)==['-a','-n']
    assert 'still mounted' in call('log',arg=id2)
    assert exfat_flags('remount-ro',1)==['-a','-n']
    assert 'still read-only' in call('log',arg=id2)
    before=(root/'calls').read_bytes()
    script(checked,id2,k2,code=1)
    assert 'already read-only' in call('log',arg=id2) and (root/'calls').read_bytes()==before
    print('OK: exFAT repair retry, offline checks, verification and read-only safety',flush=True)
    def repair_target(job):
        target=json.loads(call('repair-target',method='POST',arg=job))
        assert target['mount']=='35:8:1' and target['path']==str(usb)
        return job,target['key'],target['mount'],target['ticket']
    def usb_files():
        return {p:(p.stat().st_mtime_ns,p.read_bytes()) for p in usb.rglob('*') if p.is_file()}
    snapshots=usb_files()
    last=history(id2)
    assert jobs()[id2]['readOnly']
    (root/'mounts').write_text(f'{node} {usb} exfat ro,nosuid,nodev 0 0\n')
    checks.write_text('')
    args=repair_target(id2)
    script(checked,*args,TEST_CASE='retry')
    assert ' -o rw,nosuid,nodev ' in checks.read_text()
    assert 'Running fsck.exfat -y' in call('log',arg=id2)
    assert jobs()[id2]['status']=='repaired' and not jobs()[id2].get('readOnly')
    assert history(id2)==last
    checks.write_text('')
    script(checked,*args,code=1)
    assert 'expired or changed' in call('log',arg=id2)
    args=repair_target(id2)
    mounts.write_text(entry.replace('35 23','37 23'))
    script(checked,*args,code=1)
    assert checks.read_text()=='' and jobs()[id2]['status']=='repair_error'
    mounts.write_text(entry.replace('ext4','exfat'))
    (root/'mounts').write_text(f'{node} {usb} exfat rw,nosuid,nodev 0 0\n')
    script(missing,*repair_target(id2),code=69)
    assert checks.read_text()=='' and jobs()[id2]['status']=='repair_skipped'
    # Manual repair is independent of the automatic setting and the schedule.
    previous_history=history(id1)
    script(checked,*repair_target(id1))
    assert history(id1)==previous_history and jobs()[id1]['status']=='repaired'
    assert history(id2)==last and usb_files()==snapshots and (root/'calls').read_bytes()==before
    print('OK: manual repair reopens a verified read-only partition and preserves USB files and backup timestamps',flush=True)
    finish2.write_text('prior result\n')
    previous_success=history(id2)[1]
    assert check_run(case='fail',code=1)==[]
    assert check_run(case='flush-error',code=1)==[]
    assert finish2.read_text()=='prior result\n'
    assert check_run(case='marker-flush-error',code=1)==[]
    assert 'Could not write or flush the completion marker' in call('log',arg=id2)
    finish2.write_text('prior result\n')
    assert check_run(case='busy',code=1)==[f'umount {usb}']
    assert 'busy' in call('log',arg=id2)
    assert ' -o ro,' in check_run(case='check-error',code=1)[-1]
    assert 'Diagnostic from stderr' in call('log',arg=id2) and 'exit 4' in call('log',arg=id2)
    check_run(case='mount-error',code=1)
    assert 'Could not safely remount' in call('log',arg=id2)
    mounts.write_text(entry)
    assert history(id2)[1]==previous_success and finish2.read_text()!='prior result\n'
    checks.write_text('')
    mounts.write_text(entry+entry.replace('35 23','36 23').replace(str(usb),str(root/'bind')))
    script(checked,id2,k2,code=1)
    assert checks.read_text()=='' and 'additional mounts' in call('log',arg=id2)
    mounts.write_text(entry)
    ns=root/'proc/123/ns'
    ns.mkdir(parents=True)
    (ns/'mnt').symlink_to(mounts)
    (ns.parent/'mountinfo').write_text(entry)
    script(checked,id2,k2,code=1)
    assert checks.read_text()=='' and 'another active mount' in call('log',arg=id2)
    (ns.parent/'mountinfo').write_text('2 1 0:2 / / rw - tmpfs tmpfs rw\n')
    script(checked,id2,k1,code=1)
    assert checks.read_text()=='' and 'authorization does not match' in call('log',arg=id2)
    started_check=time.monotonic()
    run=subprocess.Popen([checked,id2,k2],env=env|{'TEST_CASE':'slow-check'})
    try:
        wait(id2,'checking')
        for _ in range(100):
            if (root/'waiting-for-check').exists(): break
            time.sleep(.01)
        assert (root/'waiting-for-check').exists()
        assert all(row['usbPaused'] and not row['driveFound'] and 'usbSpace' not in row for row in jobs().values())
        assert json.loads(call('choices'))['drives']==[]
        call('marker',method='POST',arg=id1,body=str(usb),code=409)
        call('repair-target',method='POST',arg=id1,code=409)
        call('stop',method='POST',arg=id2,code=409)
        start(id1)
        wait(id1,'waiting')
        assert 'USB destination' not in call('log',arg=id1)
        assert run.wait(timeout=10)==0,call('log',arg=id2)
        assert time.monotonic()-started_check>=5
        wait(id1,'success')
    finally:
        if run.poll() is None: run.terminate(); run.wait(timeout=10)
    (root/'rsync-started').unlink(missing_ok=True)
    run=subprocess.Popen([checked,id2,k2],env=env|{'TEST_CASE':'slow'})
    try:
        for _ in range(150):
            if (root/'rsync-started').exists():break
            time.sleep(.02)
        assert (root/'rsync-started').exists()
        start(id1)
        wait(id1,'waiting')
        worker=state/'jobs'/id1/'worker'
        for _ in range(100):
            if worker.exists():break
            time.sleep(.02)
        pid=worker.read_text().split()[0]
        assert Path(f'/proc/{pid}/cwd').resolve()!=usb
        assert run.wait(timeout=10)==0,call('log',arg=id2)
        wait(id1,'success')
    finally:
        if run.poll() is None: run.terminate(); run.wait(timeout=10)
    print('OK: offline repair, unsupported formats, busy drive, failure and remount handling',flush=True)
    # A rotating set uses one job marker, with only one destination online at a time.
    original_finish=finish1.read_bytes()
    mounts.write_text(other_entry)
    call('marker',arg=id1,method='POST',body=str(other))
    assert (other/f'.drvky-mirror-{k1}').read_bytes()==b''
    assert drive_state(id1)==(True,'')
    script(pkg/'target/bin/run-backup','scheduled',id1)
    assert jobs()[id1]['status']=='success' and (other/'Pictures/copied.txt').is_file()
    assert finish1.read_bytes()==original_finish
    before=(root/'calls').read_bytes()
    mounts.write_text(entry+other_entry)
    conflict=jobs()[id1]
    assert conflict['driveConflict'] and not conflict['driveFound'] and 'usbSpace' not in conflict
    call('repair-target',method='POST',arg=id1,code=409)
    start(id1)
    wait(id1,'error')
    assert 'Multiple USB drives' in call('log',arg=id1) and (root/'calls').read_bytes()==before
    mounts.write_text(entry)
    assert jobs()[id1]['driveFound'] and 'driveConflict' not in jobs()[id1]
    print('OK: rotating drives with one marker, duplicate destinations block copying and deletion',flush=True)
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
