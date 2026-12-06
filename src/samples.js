/**
 * Authentic QNX SDP 8.0 reference demonstration fixtures (clearly labeled as
 * synthetic reference captures matching exact QNX 8.0 traceprinter / mkifs / slog2info formats).
 */

export const SAMPLE_TRACES = Object.freeze({
  adasInversion: {
    id: 'adasInversion',
    label: 'ADAS Braking — Priority Inversion & High IRQ Incident (Reference Capture)',
    description:
      'High-priority brake_ctrl (prio 63) blocks via MsgSend on low-priority sensor_hub (prio 12, configured with fixed-priority channel) while medium-priority camera_inf (prio 32) preempts CPU:00 — causing a 1,820 us IPC stall and IRQ 42 spike.',
    content: `# Synthetic reference QNX 8.0 traceprinter capture (1 MHz = 1 tick per us)
TRACE_CYCLES_PER_SEC::1000000
t:0x00000000 CPU:00 PROCESS  :PROCCREATE_NAME ppid:0 pid:1 name:/proc/boot/procnto-smp-instr
t:0x0000000a CPU:00 PROCESS  :PROCCREATE_NAME ppid:1 pid:102 name:/proc/boot/sensor_hub
t:0x00000014 CPU:00 PROCESS  :PROCCREATE_NAME ppid:1 pid:204 name:/proc/boot/camera_inf
t:0x0000001e CPU:00 PROCESS  :PROCCREATE_NAME ppid:1 pid:308 name:/proc/boot/brake_ctrl
t:0x00000028 CPU:00 PROCESS  :PROCCREATE_NAME ppid:1 pid:412 name:/proc/boot/io-sock
t:0x00000032 CPU:00 THREAD   :THNAME pid:102 tid:1 priority:12 name:hub_srv
t:0x00000034 CPU:00 THREAD   :THNAME pid:204 tid:1 priority:32 name:cam_infer
t:0x00000036 CPU:00 THREAD   :THNAME pid:308 tid:1 priority:63 name:brake_loop
t:0x00000038 CPU:01 THREAD   :THNAME pid:412 tid:1 priority:24 name:rx_worker
t:0x00000064 CPU:00 THREAD   :THRUNNING pid:102 tid:1 priority:12
t:0x00000064 CPU:01 THREAD   :THRUNNING pid:412 tid:1 priority:24
t:0x0000012c CPU:00 THREAD   :THRUNNING pid:308 tid:1 priority:63
t:0x0000015e CPU:00 KER_CALL :MSG_SENDV/11 coid:0x40000001
t:0x00000168 CPU:00 COMM     :SND_MESSAGE rcvid:0x000000a1 spid:308 stid:1 pid:102
t:0x00000172 CPU:00 THREAD   :THREPLY pid:308 tid:1 priority:63 server_pid:102 server_prio:12
t:0x00000190 CPU:00 THREAD   :THRUNNING pid:204 tid:1 priority:32
t:0x000001c2 CPU:01 INT_ENTR :0x2a irq:42
t:0x0000030c CPU:01 INT_EXIT :0x2a irq:42
t:0x00000352 CPU:01 COMM     :SND_PULSE_EXE scoid:0x40000002 pid:412
t:0x00000384 CPU:01 KER_CALL :MSG_RECEIVEV/14 chid:1
t:0x000005dc CPU:00 THREAD   :THREADY pid:204 tid:1 priority:32
t:0x000005e6 CPU:00 THREAD   :THRUNNING pid:102 tid:1 priority:12
t:0x00000640 CPU:00 COMM     :REC_MESSAGE rcvid:0x000000a1 pid:102
t:0x00000834 CPU:00 KER_CALL :MSG_REPLYV/15 rcvid:0x000000a1 status:0x00000000
t:0x00000884 CPU:00 COMM     :REPLY_MESSAGE rcvid:0x000000a1 pid:308 tid:1
t:0x00000898 CPU:00 THREAD   :THRUNNING pid:308 tid:1 priority:63
t:0x000009c4 CPU:00 KER_CALL :MSG_SENDV/11 coid:0x40000003
t:0x000009ce CPU:00 COMM     :SND_MESSAGE rcvid:0x000000a2 spid:308 stid:1 pid:412
t:0x00000a00 CPU:01 COMM     :REC_MESSAGE rcvid:0x000000a2 pid:412
t:0x00000a64 CPU:01 KER_CALL :MSG_REPLYV/15 rcvid:0x000000a2 status:0x00000000
t:0x00000a6e CPU:01 COMM     :REPLY_MESSAGE rcvid:0x000000a2 pid:308 tid:1
t:0x00000ab4 CPU:01 INT_ENTR :0x2a irq:42
t:0x00000afa CPU:01 INT_EXIT :0x2a irq:42
t:0x00000bb8 CPU:00 THREAD   :THNANOSLEEP pid:308 tid:1 priority:63
t:0x00000bc2 CPU:00 THREAD   :THRUNNING pid:204 tid:1 priority:32
t:0x00000d48 CPU:01 THREAD   :THRECEIVE pid:412 tid:1 priority:24`,
  },
  healthyServo: {
    id: 'healthyServo',
    label: 'Robotics Servo Loop — Clean Priority Inheritance (Reference Capture)',
    description:
      'Priority inheritance active on QNX 8.0 channel: fast 140 us MsgSend RTT, IRQ latency <= 42 us, zero priority inversions across 2 SMP cores.',
    content: `# Synthetic reference QNX 8.0 traceprinter capture (1 MHz)
TRACE_CYCLES_PER_SEC::1000000
t:0x00000000 CPU:00 PROCESS  :PROCCREATE_NAME ppid:0 pid:1 name:/proc/boot/procnto-smp-instr
t:0x00000005 CPU:00 PROCESS  :PROCCREATE_NAME ppid:1 pid:501 name:/proc/boot/imu_srv
t:0x0000000a CPU:00 PROCESS  :PROCCREATE_NAME ppid:1 pid:502 name:/proc/boot/servo_ctrl
t:0x0000000f CPU:00 PROCESS  :PROCCREATE_NAME ppid:1 pid:503 name:/proc/boot/telemetry
t:0x00000014 CPU:00 THREAD   :THNAME pid:501 tid:1 priority:60 name:imu_dispatch
t:0x00000016 CPU:00 THREAD   :THNAME pid:502 tid:1 priority:60 name:pid_loop
t:0x00000018 CPU:01 THREAD   :THNAME pid:503 tid:1 priority:15 name:log_tx
t:0x00000032 CPU:00 THREAD   :THRUNNING pid:502 tid:1 priority:60
t:0x00000032 CPU:01 THREAD   :THRUNNING pid:503 tid:1 priority:15
t:0x00000096 CPU:00 KER_CALL :MSG_SENDV/11 coid:0x40000001
t:0x0000009c CPU:00 COMM     :SND_MESSAGE rcvid:0x00000011 spid:502 stid:1 pid:501
t:0x000000aa CPU:00 THREAD   :THRUNNING pid:501 tid:1 priority:60
t:0x000000b4 CPU:00 COMM     :REC_MESSAGE rcvid:0x00000011 pid:501
t:0x00000118 CPU:00 KER_CALL :MSG_REPLYV/15 rcvid:0x00000011 status:0x00000000
t:0x00000128 CPU:00 COMM     :REPLY_MESSAGE rcvid:0x00000011 pid:502 tid:1
t:0x00000132 CPU:00 THREAD   :THRUNNING pid:502 tid:1 priority:60
t:0x00000190 CPU:01 INT_ENTR :0x14 irq:20
t:0x000001ba CPU:01 INT_EXIT :0x14 irq:20
t:0x00000258 CPU:00 THREAD   :THNANOSLEEP pid:502 tid:1 priority:60
t:0x000003e8 CPU:01 THREAD   :THRECEIVE pid:503 tid:1 priority:15`,
  },
});

export const SAMPLE_BUILDFILES = Object.freeze({
  legacyInsecure: {
    id: 'legacyInsecure',
    label: 'Legacy QNX 7.x-style Buildfile (Multiple Issues)',
    content: `[image=0x80200000]
[virtual=x86_64,elf]
.bootstrap = {
    startup-x86 -v
    PATH=/proc/boot:/bin procnto-smp -v
}

[+script]
.script = {
    SYSNAME=nto
    PATH=/proc/boot:/bin
    sched_aps NET 20 5
    slogger2 &
    io-pkt-v4-hc -d e1000 &
    qconn &
    sensor_hub &
    [+session] ksh &
}

[perms=0777] /etc/sensor.cfg = ./sensor.cfg
libc.so
libc.so
slogger2
io-pkt-v4-hc
qconn
ksh`,
  },
  hardenedQnx8: {
    id: 'hardenedQnx8',
    label: 'Hardened QNX 8.0 Buildfile (APS + Secpol + io-sock)',
    content: `[image=0x80200000]
[virtual=x86_64,elf]
[+keeplinked]
.bootstrap = {
    startup-x86 -v
    [module=aps] PATH=/proc/boot:/bin:/usr/bin LD_LIBRARY_PATH=/proc/boot:/lib:/usr/lib procnto-smp-instr -bl -v
}

[+script]
.script = {
    SYSNAME=nto
    TERM=qansi
    PATH=/proc/boot:/bin:/usr/bin
    LD_LIBRARY_PATH=/proc/boot:/lib:/usr/lib
    procmgr_symlink ../../proc/boot/ldqnx-64.so.2 /usr/lib/ldqnx-64.so.2

    display_msg "Booting hardened QNX 8.0 image..."
    secpolpush /proc/boot/secpol.bin

    sched_aps BrakeCtrl 35 12
    sched_aps SensorHub 25 6
    sched_aps NetStack 20 4

    on -T slogger2_t slogger2 &
    waitfor /dev/slog2

    on -X aps=NetStack -T io_sock_t io-sock -m phy -d vtnet &
    waitfor /dev/socket

    on -X aps=SensorHub -T sensor_hub_t sensor_hub &
    on -X aps=BrakeCtrl -T brake_ctrl_t brake_ctrl &

    [+session] on -T console_t ksh &
}

[type=link] /bin/sh=/bin/ksh
[type=link] /tmp=/dev/shmem
[perms=0640] /etc/sensor.cfg = ./sensor.cfg
[type=file] /proc/boot/secpol.bin = ./secpol.bin
libc.so
ldqnx-64.so.2
slogger2
io-sock
sensor_hub
brake_ctrl
ksh`,
  },
});

export const SAMPLE_SLOG2 = `# Synthetic reference QNX 8.0 slog2info output aligned with ADAS incident trace
t:100us     sensor_hub.102   main*  1  I  ChannelCreate(_NTO_CHF_FIXED_PRIORITY) chid=1
t:350us     brake_ctrl.308   ctrl*  2  N  Dispatching braking frame seq=4091
t:480us     io_sock.412      net    5  W  IRQ 42 ISR duration spike on CPU:01 (330 us)
t:1600us    camera_inf.204   nn     3  W  Preempting CPU:00 inference batch=8 (APS throttle inactive)
t:2180us    brake_ctrl.308   ctrl*  9  C  MsgSend RTT 1820 us exceeded 1000 us real-time budget!
t:2670us    io_sock.412      net    1  I  CAN/Eth telemetry ack sent (160 us RTT)`;
