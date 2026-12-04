#include "stm32f4xx_hal.h"
#include "shell.h"
#include "stdio.h"
#include "stdlib.h"
#include "math.h"
#include "serial.h"
#include "foc_cmd.h"

static volatile uint8_t s_foc_enable = 0;

static float s_foc_phase    = 0.0f;
static float s_foc_temp_f   = 25.0f;
static float s_foc_temp_dir = 1.0f;

void Foc_Cmd_Init(void)
{
    s_foc_enable   = 0;
    s_foc_phase    = 0.0f;
    s_foc_temp_f   = 25.0f;
    s_foc_temp_dir = 1.0f;
}

void Foc_BackgroundUpdate(void)
{
    if (s_foc_enable && Shell_ConsumeCtrlC()) {
        s_foc_enable = 0;
        printf("\r\n[Ctrl+C] FOC stream stopped\r\n");
    }

    if (!s_foc_enable) return;

    static uint32_t last_tick = 0;
    uint32_t now = HAL_GetTick();
    if ((now - last_tick) < 1) return;
    last_tick = now;

    s_foc_phase += 0.06283185f;
    if (s_foc_phase > 6.2831853f) s_foc_phase -= 6.2831853f;

    s_foc_temp_f += s_foc_temp_dir * 0.01f;
    if (s_foc_temp_f >= 36.0f) { s_foc_temp_f = 36.0f; s_foc_temp_dir = -1.0f; }
    if (s_foc_temp_f <= 25.0f) { s_foc_temp_f = 25.0f; s_foc_temp_dir =  1.0f; }

    const float AMP = 0.15f;
    const float OFF = 2.0943951f;

    float ia = AMP * sinf(s_foc_phase);
    float ib = AMP * sinf(s_foc_phase - OFF);
    float ic = AMP * sinf(s_foc_phase + OFF);

    printf("\rFOC ia=%+.3f ib=%+.3f ic=%+.3f temp=%.1f",
           ia, ib, ic, s_foc_temp_f);
}

int foc(int argc, char **argv)
{
    if (argc < 2) {
        printf("FOC stream: %s (foc 1=start, 0=stop)\r\n",
               s_foc_enable ? "ON" : "OFF");
        return 0;
    }

    int val = atoi(argv[1]);
    if (val == 1) {
        s_foc_phase    = 0.0f;
        s_foc_temp_f   = 25.0f;
        s_foc_temp_dir = 1.0f;
        s_foc_enable   = 1;
        printf("FOC stream: ON (1ms period)\r\n");
    } else {
        s_foc_enable = 0;
        printf("FOC stream: OFF\r\n");
    }
    return 0;
}
SHELL_EXPORT_CMD(SHELL_CMD_PERMISSION(0)|SHELL_CMD_TYPE(SHELL_TYPE_CMD_MAIN), foc, foc, "1=start 0=stop");