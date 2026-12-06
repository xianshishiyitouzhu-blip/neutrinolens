/*
 * NeutrinoLens Companion Target Probe for QNX Neutrino RTOS 8.0 (SDP 8.0)
 *
 * Demonstrates QNX 8.0 synchronous message-passing IPC and reproduces classic
 * priority inversion on demand for `tracelogger` / `traceprinter` capture:
 *
 *   Default mode (Priority Inheritance ON):
 *     ChannelCreate(0)
 *     -> High-priority client (prio 63) calling MsgSend() elevates the
 *        low-priority server thread (prio 12) to prio 63 while replying,
 *        preventing medium-priority CPU contender (prio 32) preemption.
 *
 *   Fixed-priority mode (`--fixed-prio`, Priority Inheritance OFF):
 *     ChannelCreate(_NTO_CHF_FIXED_PRIORITY)
 *     -> Server remains at prio 12; medium-priority thread (prio 32) preempts
 *        CPU:0, producing a classic QNX-RT-001 priority inversion measurable in
 *        `traceprinter` and correlated via `slog2info`.
 *
 * Cross-compile on a host with QNX SDP 8.0 sourced (`source qnxsdp-env.sh`):
 *   qcc -Vgcc_ntox86_64 -O2 -Wall -Wextra -o ipc_probe ipc_probe.c -lslog2
 *   qcc -Vgcc_ntoaarch64le -O2 -Wall -Wextra -o ipc_probe_arm64 ipc_probe.c -lslog2
 *
 * MIT License — NeutrinoLens
 */

#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/neutrino.h>
#include <sys/slog2.h>
#include <sys/syspage.h>
#include <sys/trace.h>
#include <time.h>
#include <unistd.h>

#define PRIO_SERVER_LOW   12
#define PRIO_CONTENDER    32
#define PRIO_CLIENT_HIGH  63

#define USR_EV_REQ_START  100
#define USR_EV_REQ_DONE   101
#define USR_EV_WARN_RTT   102

typedef struct {
    uint32_t seq;
    uint32_t work_loops;
    uint64_t send_ns;
} probe_req_t;

typedef struct {
    uint32_t seq;
    int32_t  effective_prio;
    uint64_t server_ns;
} probe_rep_t;

typedef struct {
    int chid;
    int fixed_prio;
    int iterations;
    uint32_t work_loops;
    uint64_t budget_us;
    volatile int stop_flag;
    slog2_buffer_t slog_buf;
} probe_ctx_t;

static uint64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static void busy_spin(uint32_t loops) {
    volatile uint32_t acc = 0;
    for (uint32_t i = 0; i < loops; i++) {
        acc += (i ^ 0x5a5a5a5aU);
    }
    (void)acc;
}

static void pin_to_cpu0(void) {
    unsigned runmask = 0x01U;
    (void)ThreadCtl(_NTO_TCTL_RUNMASK, (void *)(uintptr_t)runmask);
}

static void *server_thread(void *arg) {
    probe_ctx_t *ctx = (probe_ctx_t *)arg;
    pthread_setname_np(pthread_self(), "hub_srv");
    pin_to_cpu0();

    for (int i = 0; i < ctx->iterations; i++) {
        probe_req_t req;
        rcvid_t rcvid = MsgReceive(ctx->chid, &req, sizeof(req), NULL);
        if (rcvid < 0) {
            if (errno == EINTR) continue;
            perror("MsgReceive");
            break;
        }
        if (rcvid == 0) {
            /* Ignore stray pulse in this minimal probe */
            continue;
        }

        struct sched_param sp;
        int policy = 0;
        pthread_getschedparam(pthread_self(), &policy, &sp);

        busy_spin(req.work_loops);

        probe_rep_t rep;
        rep.seq = req.seq;
        rep.effective_prio = sp.sched_curpriority;
        rep.server_ns = now_ns();

        if (MsgReply(rcvid, EOK, &rep, sizeof(rep)) == -1) {
            perror("MsgReply");
        }
    }
    return NULL;
}

static void *contender_thread(void *arg) {
    probe_ctx_t *ctx = (probe_ctx_t *)arg;
    pthread_setname_np(pthread_self(), "cam_infer");
    pin_to_cpu0();

    struct timespec nap = { 0, 500000L }; /* 500 us periodic burst */
    while (!ctx->stop_flag) {
        busy_spin(ctx->work_loops * 3U);
        nanosleep(&nap, NULL);
    }
    return NULL;
}

static int spawn_rt_thread(pthread_t *tid, int priority, void *(*fn)(void *), void *arg) {
    pthread_attr_t attr;
    struct sched_param param;
    memset(&param, 0, sizeof(param));
    param.sched_priority = priority;

    pthread_attr_init(&attr);
    pthread_attr_setinheritsched(&attr, PTHREAD_EXPLICIT_SCHED);
    pthread_attr_setschedpolicy(&attr, SCHED_FIFO);
    pthread_attr_setschedparam(&attr, &param);

    int rc = pthread_create(tid, &attr, fn, arg);
    pthread_attr_destroy(&attr);
    return rc;
}

static void init_slog2(probe_ctx_t *ctx) {
    slog2_buffer_set_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.buffer_set_name = "ipc_probe";
    cfg.num_buffers = 1;
    cfg.verbosity_level = SLOG2_INFO;
    cfg.buffer_config[0].buffer_name = "ctrl";
    cfg.buffer_config[0].num_pages = 2;

    if (slog2_register(&cfg, &ctx->slog_buf, 0) == -1) {
        ctx->slog_buf = NULL;
    }
}

static void print_help(const char *prog) {
    printf("Usage: %s [--fixed-prio] [--iterations N] [--work N] [--budget-us N]\n", prog);
}

int main(int argc, char **argv) {
    probe_ctx_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.iterations = 20;
    ctx.work_loops = 120000U;
    ctx.budget_us = 1000ULL;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--fixed-prio") == 0) {
            ctx.fixed_prio = 1;
        } else if (strcmp(argv[i], "--iterations") == 0 && i + 1 < argc) {
            ctx.iterations = atoi(argv[++i]);
        } else if (strcmp(argv[i], "--work") == 0 && i + 1 < argc) {
            ctx.work_loops = (uint32_t)strtoul(argv[++i], NULL, 10);
        } else if (strcmp(argv[i], "--budget-us") == 0 && i + 1 < argc) {
            ctx.budget_us = (uint64_t)strtoull(argv[++i], NULL, 10);
        } else if (strcmp(argv[i], "-h") == 0 || strcmp(argv[i], "--help") == 0) {
            print_help(argv[0]);
            return 0;
        }
    }

    if (ctx.iterations < 1) ctx.iterations = 1;

    init_slog2(&ctx);
    pthread_setname_np(pthread_self(), "brake_loop");
    pin_to_cpu0();

    unsigned ch_flags = ctx.fixed_prio ? _NTO_CHF_FIXED_PRIORITY : 0U;
    ctx.chid = ChannelCreate(ch_flags);
    if (ctx.chid == -1) {
        perror("ChannelCreate");
        return 1;
    }

    if (ctx.slog_buf) {
        slog2f(ctx.slog_buf, 1, SLOG2_INFO,
               "ChannelCreate(%s) chid=%d iterations=%d",
               ctx.fixed_prio ? "_NTO_CHF_FIXED_PRIORITY" : "0",
               ctx.chid, ctx.iterations);
    }

    pthread_t srv_tid, cmp_tid;
    int rc = spawn_rt_thread(&srv_tid, PRIO_SERVER_LOW, server_thread, &ctx);
    if (rc != 0) {
        fprintf(stderr, "Failed to spawn server thread (run with PROCMGR_AID_PRIORITY or root): %s\n", strerror(rc));
        ChannelDestroy(ctx.chid);
        return 1;
    }

    /* Elevate caller (client) to high real-time priority */
    struct sched_param client_sp;
    memset(&client_sp, 0, sizeof(client_sp));
    client_sp.sched_priority = PRIO_CLIENT_HIGH;
    (void)pthread_setschedparam(pthread_self(), SCHED_FIFO, &client_sp);

    int contender_started = (spawn_rt_thread(&cmp_tid, PRIO_CONTENDER, contender_thread, &ctx) == 0);

    int coid = ConnectAttach(0, 0, ctx.chid, _NTO_SIDE_CHANNEL, 0);
    if (coid == -1) {
        perror("ConnectAttach");
        ctx.stop_flag = 1;
        ChannelDestroy(ctx.chid);
        return 1;
    }

    uint64_t max_rtt_us = 0;
    uint64_t sum_rtt_us = 0;
    int over_budget = 0;

    printf("NeutrinoLens ipc_probe | mode=%s | iters=%d | budget=%llu us\n",
           ctx.fixed_prio ? "FIXED_PRIO (inversion demo)" : "PRIO_INHERIT (healthy)",
           ctx.iterations, (unsigned long long)ctx.budget_us);

    struct timespec pace = { 0, 1000000L }; /* 1 ms between requests */
    for (int i = 0; i < ctx.iterations; i++) {
        probe_req_t req;
        probe_rep_t rep;
        req.seq = (uint32_t)(i + 1);
        req.work_loops = ctx.work_loops;
        req.send_ns = now_ns();

        TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, USR_EV_REQ_START, "ipc_probe:send");
        if (MsgSend(coid, &req, sizeof(req), &rep, sizeof(rep)) == -1) {
            perror("MsgSend");
            break;
        }
        uint64_t end = now_ns();
        TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, USR_EV_REQ_DONE, "ipc_probe:reply");

        uint64_t rtt_us = (end - req.send_ns) / 1000ULL;
        sum_rtt_us += rtt_us;
        if (rtt_us > max_rtt_us) max_rtt_us = rtt_us;

        if (rtt_us > ctx.budget_us) {
            over_budget++;
            TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, USR_EV_WARN_RTT, "ipc_probe:budget_exceeded");
            if (ctx.slog_buf) {
                slog2f(ctx.slog_buf, 9, SLOG2_CRITICAL,
                       "MsgSend seq=%u RTT %llu us exceeded %llu us budget (srv_prio=%d)",
                       req.seq, (unsigned long long)rtt_us,
                       (unsigned long long)ctx.budget_us, rep.effective_prio);
            }
        }
        nanosleep(&pace, NULL);
    }

    ctx.stop_flag = 1;
    ConnectDetach(coid);
    pthread_join(srv_tid, NULL);
    if (contender_started) {
        pthread_join(cmp_tid, NULL);
    }
    ChannelDestroy(ctx.chid);

    printf("Summary | avg_rtt=%llu us | max_rtt=%llu us | over_budget=%d/%d\n",
           (unsigned long long)(sum_rtt_us / (uint64_t)ctx.iterations),
           (unsigned long long)max_rtt_us,
           over_budget, ctx.iterations);
    return 0;
}
