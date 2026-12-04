#include "esp8266.h"
#include "shell.h"
#include "stdio.h"
#include "string.h"
#include "stdlib.h"

uint8_t s_esp_rx_buf[ESP8266_RX_BUF_SIZE];

static volatile uint8_t  s_rx_cplt = 0;
static volatile uint16_t s_rx_size = 0;
static volatile uint8_t  s_esp_initialized = 0;
static Esp8266_YieldCb   s_yield_cb = NULL;

static int s_rssi_to_bars(int rssi)
{
    if (rssi >= -55) return 5;
    if (rssi >= -65) return 4;
    if (rssi >= -75) return 3;
    if (rssi >= -85) return 2;
    if (rssi >= -95) return 1;
    return 0;
}

static void s_print_bars(int n)
{
    printf("[");
    for (int i = 0; i < 5; i++)
    {
        putchar(i < n ? '=' : ' ');
    }
    printf("]");
}

static int s_display_width(const char *s)
{
    int w = 0;
    const unsigned char *p = (const unsigned char *)s;
    while (*p)
    {
        if (*p >= 0xC0)
        {
            w += 2;
            int byte_count;
            if (*p >= 0xF0) byte_count = 4;
            else if (*p >= 0xE0) byte_count = 3;
            else byte_count = 2;
            for (int i = 1; i < byte_count && p[i]; i++) byte_count = byte_count;
            p++;
            while (*p >= 0x80 && *p < 0xC0) { p++; byte_count--; if (byte_count <= 1) break; }
        }
        else
        {
            w++;
            p++;
        }
    }
    return w;
}

static void s_print_ssid_col(const char *ssid, int col_width)
{
    int w = s_display_width(ssid);
    printf("%s", ssid);
    int pad = col_width - w;
    if (pad < 0) pad = 0;
    for (int i = 0; i < pad; i++) putchar(' ');
}

static void s_wait_yield(uint32_t ms)
{
    uint32_t start = HAL_GetTick();
    while ((HAL_GetTick() - start) < ms)
    {
        if (s_yield_cb) s_yield_cb();
        HAL_Delay(1);
    }
}

void Esp8266_Init(void)
{
    HAL_UARTEx_ReceiveToIdle_IT(&ESP8266_UART_HANDLE, s_esp_rx_buf, sizeof(s_esp_rx_buf));
    s_esp_initialized = 1;
}

void Esp8266_SetYieldCb(Esp8266_YieldCb cb)
{
    s_yield_cb = cb;
}

void Esp8266_RxEventCallback(uint16_t Size)
{
    if (!s_esp_initialized) return;
    s_rx_size = Size;
    s_rx_cplt = 1;
}

void Esp8266_ConsumeRx(uint8_t *out_buf, uint16_t out_size, uint16_t *out_len)
{
    if (!s_rx_cplt) { *out_len = 0; return; }
    uint16_t len;
    __disable_irq();
    len = (s_rx_size < out_size) ? s_rx_size : out_size;
    memcpy(out_buf, s_esp_rx_buf, len);
    memset(s_esp_rx_buf, 0, sizeof(s_esp_rx_buf));
    s_rx_cplt = 0;
    __enable_irq();

    HAL_UARTEx_ReceiveToIdle_IT(&ESP8266_UART_HANDLE, s_esp_rx_buf, sizeof(s_esp_rx_buf));
    *out_len = len;
}

void Esp8266_FlushRx(void)
{
    __disable_irq();
    memset(s_esp_rx_buf, 0, sizeof(s_esp_rx_buf));
    s_rx_cplt = 0;
    __enable_irq();

    HAL_UARTEx_ReceiveToIdle_IT(&ESP8266_UART_HANDLE, s_esp_rx_buf, sizeof(s_esp_rx_buf));
}

Esp8266_Status_t Esp8266_SendAT(const char *cmd, const char *expected, char *resp_buf, uint16_t resp_size, uint32_t timeout_ms)
{
    if (!s_esp_initialized) return ESP_ERR_NO_RESPONSE;

    Esp8266_FlushRx();

    static char cmd_with_crlf[128];
    snprintf(cmd_with_crlf, sizeof(cmd_with_crlf), "%s\r\n", cmd);
    HAL_UART_Transmit(&ESP8266_UART_HANDLE, (uint8_t *)cmd_with_crlf, strlen(cmd_with_crlf), ESP8266_TX_TIMEOUT_MS);

    uint32_t start = HAL_GetTick();
    uint16_t total_len = 0;
    static uint8_t rx_tmp[ESP8266_RX_BUF_SIZE];

    while ((HAL_GetTick() - start) < timeout_ms)
    {
        uint16_t chunk_len = 0;
        Esp8266_ConsumeRx(rx_tmp, sizeof(rx_tmp), &chunk_len);

        if (chunk_len > 0)
        {
            if (resp_buf && total_len < resp_size - 1)
            {
                uint16_t copy = (chunk_len < (resp_size - 1 - total_len)) ? chunk_len : (resp_size - 1 - total_len);
                memcpy(resp_buf + total_len, rx_tmp, copy);
                total_len += copy;
                resp_buf[total_len] = '\0';
            }
        }

        if (expected && resp_buf && total_len > 0)
        {
            if (strstr(resp_buf, expected) != NULL) return ESP_OK;
            if (strstr(resp_buf, "ERROR") != NULL) return ESP_ERR_NO_RESPONSE;
        }

        s_wait_yield(5);
    }

    if (resp_buf && total_len > 0 && strstr(resp_buf, "OK") != NULL) return ESP_OK;

    return ESP_ERR_TIMEOUT;
}

static Esp8266_Status_t s_do_at(const char *cmd)
{
    char resp[64];
    return Esp8266_SendAT(cmd, "OK", resp, sizeof(resp), ESP8266_WAIT_TIMEOUT_MS);
}

static Esp8266_Status_t s_ensure_esp_ready(void)
{
    static uint8_t checked = 0;
    if (checked) return ESP_OK;

    for (int attempt = 0; attempt < 3; attempt++)
    {
        s_wait_yield(300);
        Esp8266_FlushRx();
        s_wait_yield(100);

        Esp8266_Status_t st = s_do_at("AT");
        if (st == ESP_OK)
        {
            s_do_at("ATE0");
            s_wait_yield(100);
            s_do_at("AT+CWMODE=1");
            s_wait_yield(300);
            checked = 1;
            return ESP_OK;
        }
    }
    return ESP_ERR_NO_RESPONSE;
}

Esp8266_Status_t Esp8266_CheckOK(void)
{
    char resp[16];
    return Esp8266_SendAT("AT", "OK", resp, sizeof(resp), ESP8266_WAIT_TIMEOUT_MS);
}

Esp8266_Status_t Esp8266_SetMode(uint8_t mode)
{
    char cmd[32];
    char resp[16];
    snprintf(cmd, sizeof(cmd), "AT+CWMODE=%u", mode);
    Esp8266_Status_t st = Esp8266_SendAT(cmd, "OK", resp, sizeof(resp), ESP8266_WAIT_TIMEOUT_MS);
    s_wait_yield(500);
    return st;
}

Esp8266_Status_t Esp8266_ScanAPs(void)
{
    if (s_ensure_esp_ready() != ESP_OK)
    {
        printf("ESP8266 not responding - check wiring!\r\n");
        return ESP_ERR_NO_RESPONSE;
    }

    static char resp[ESP8266_RX_BUF_SIZE * 2];
    memset(resp, 0, sizeof(resp));

    Esp8266_Status_t st = Esp8266_SendAT("AT+CWLAP", "OK", resp, sizeof(resp), 10000);
    if (st != ESP_OK)
    {
        printf("Scan failed (status=%d)\r\n", st);
        return st;
    }

    typedef struct { char ssid[33]; int rssi; int ch; } ApEntry;
    static ApEntry aps[16];
    int ap_count = 0;
    int hidden_count = 0;
    memset(aps, 0, sizeof(aps));

    char *p = resp;
    while ((p = strstr(p, "+CWLAP:")) != NULL && ap_count < 16)
    {
        char *paren = strchr(p, '(');
        if (!paren) { p++; continue; }

        char *q1 = strchr(paren, '"');
        if (!q1) { p++; continue; }
        q1++;

        char *q2 = strchr(q1, '"');
        if (!q2) { p++; continue; }

        uint16_t slen = q2 - q1;
        if (slen > 32) slen = 32;

        if (slen == 0)
        {
            hidden_count++;
            p = q2 + 1;
            continue;
        }

        memcpy(aps[ap_count].ssid, q1, slen);
        aps[ap_count].ssid[slen] = '\0';

        char *after = q2 + 1;
        char *comma = strchr(after, ',');
        if (comma)
        {
            aps[ap_count].rssi = atoi(comma + 1);
            char *bssid_q = strchr(comma + 1, '"');
            if (bssid_q)
            {
                char *bssid_q2 = strchr(bssid_q + 1, '"');
                if (bssid_q2)
                {
                    char *ch_comma = strchr(bssid_q2, ',');
                    if (ch_comma) aps[ap_count].ch = atoi(ch_comma + 1);
                }
            }
        }
        ap_count++;
        p = q2 + 1;
    }

    for (int i = 0; i < ap_count - 1; i++)
    {
        for (int j = i + 1; j < ap_count; j++)
        {
            if (aps[j].rssi > aps[i].rssi)
            {
                ApEntry tmp = aps[i];
                aps[i] = aps[j];
                aps[j] = tmp;
            }
        }
    }

    printf("%-4s  %-26s  %-7s  %s\r\n", "No.", "SSID", "RSSI", "SIG");
    printf("----  --------------------------  -------  -----\r\n");

    for (int i = 0; i < ap_count; i++)
    {
        int bars = s_rssi_to_bars(aps[i].rssi);
        printf("%-4d  ", i + 1);
        s_print_ssid_col(aps[i].ssid, 26);
        printf("  %5ddBm ", aps[i].rssi);
        s_print_bars(bars);
        printf("  CH%02d\r\n", aps[i].ch);
    }

    if (ap_count == 0)
    {
        printf("No WiFi AP found.\r\n");
    }
    else
    {
        printf("\r\nTotal: %d APs", ap_count);
        if (hidden_count > 0) printf(" (+%d hidden)", hidden_count);
        printf("\r\n");
    }

    return ESP_OK;
}

Esp8266_Status_t Esp8266_ConnectAP(const char *ssid, const char *password)
{
    if (s_ensure_esp_ready() != ESP_OK) return ESP_ERR_NO_RESPONSE;

    static char cmd[256];
    static char resp[32];
    snprintf(cmd, sizeof(cmd), "AT+CWJAP=\"%s\",\"%s\"", ssid, password);
    return Esp8266_SendAT(cmd, "OK", resp, sizeof(resp), 20000);
}

Esp8266_Status_t Esp8266_DisconnectAP(void)
{
    char resp[16];
    return Esp8266_SendAT("AT+CWQAP", "OK", resp, sizeof(resp), ESP8266_WAIT_TIMEOUT_MS);
}

static void s_query_print(const char *label, const char *at_cmd)
{
    static char resp[192];
    memset(resp, 0, sizeof(resp));
    Esp8266_Status_t st = Esp8266_SendAT(at_cmd, "OK", resp, sizeof(resp), 3000);
    if (st != ESP_OK)
    {
        printf("  %-18s: (no response)\r\n", label);
        return;
    }
    char *line = resp;
    char *next;
    int printed = 0;
    while ((next = strchr(line, '\r')) != NULL)
    {
        *next = '\0';
        if (line[0] != '\0' && strcmp(line, "OK") != 0)
        {
            if (!printed)
                printf("  %-18s: %s\r\n", label, line);
            else
                printf("  %-18s  %s\r\n", "", line);
            printed++;
        }
        line = next + 1;
        if (*line == '\n') line++;
        if (*line == '\0') break;
    }
    if (!printed) printf("  %-18s: (unknown)\r\n", label);
}

Esp8266_Status_t Esp8266_GetInfo(void)
{
    if (s_ensure_esp_ready() != ESP_OK)
    {
        printf("ESP8266 not responding!\r\n");
        return ESP_ERR_NO_RESPONSE;
    }

    printf("--- ESP8266 Info ---\r\n");
    s_query_print("Firmware (AT+GMR)", "AT+GMR");
    s_query_print("Mode",              "AT+CWMODE?");
    s_query_print("Connected AP",      "AT+CWJAP?");
    s_query_print("IP Address",        "AT+CIFSR");
    s_query_print("Network Status",    "AT+CPIN?");
    s_query_print("Restart reason",    "AT+CSNRST?");
    printf("-------------------\r\n");
    return ESP_OK;
}

int esp8266(int argc, char **argv)
{
    if (!s_esp_initialized)
    {
        printf("ESP8266 UART not initialized!\r\n");
        return -1;
    }

    if (argc >= 2)
    {
        if (strcmp(argv[1], "cfg") == 0 || strcmp(argv[1], "info") == 0 || strcmp(argv[1], "version") == 0)
        {
            return Esp8266_GetInfo();
        }
        else if (strcmp(argv[1], "wifi") == 0 || strcmp(argv[1], "scan") == 0)
        {
            return Esp8266_ScanAPs();
        }
        else if (strcmp(argv[1], "init") == 0)
        {
            Esp8266_FlushRx();
            HAL_Delay(300);
            Esp8266_Status_t st = Esp8266_CheckOK();
            if (st == ESP_OK)
            {
                Esp8266_SetMode(1);
                printf("ESP8266 OK, STA mode\r\n");
            }
            else
            {
                printf("ESP8266 not responding (status=%d)\r\n", st);
            }
            return st;
        }
        else if (strcmp(argv[1], "mode") == 0 && argc >= 3)
        {
            uint8_t mode = (uint8_t)atoi(argv[2]);
            Esp8266_Status_t st = Esp8266_SetMode(mode);
            printf("Set mode %u: %s\r\n", mode, st == ESP_OK ? "OK" : "FAIL");
            return st;
        }
        else if (strcmp(argv[1], "connect") == 0 && argc >= 4)
        {
            Esp8266_Status_t st = Esp8266_ConnectAP(argv[2], argv[3]);
            printf("Connect %s: %s\r\n", argv[2], st == ESP_OK ? "OK" : "FAIL");
            return st;
        }
        else if (strcmp(argv[1], "disconnect") == 0)
        {
            Esp8266_Status_t st = Esp8266_DisconnectAP();
            printf("Disconnect: %s\r\n", st == ESP_OK ? "OK" : "FAIL");
            return st;
        }
        else if (strcmp(argv[1], "test") == 0)
        {
            Esp8266_Status_t st = Esp8266_CheckOK();
            printf("AT test: %s (status=%d)\r\n", st == ESP_OK ? "OK" : "FAIL", st);
            return st;
        }
        else if (strcmp(argv[1], "raw") == 0 && argc >= 3)
        {
            static char resp[512];
            memset(resp, 0, sizeof(resp));
            Esp8266_SendAT(argv[2], NULL, resp, sizeof(resp), 3000);
            printf("%s\r\n", resp[0] ? resp : "(empty)");
            return 0;
        }
        else
        {
            printf("esp8266 <cmd> [args]\r\n");
            printf("  cfg       - show firmware & module info\r\n");
            printf("  wifi      - scan WiFi APs (sorted by RSSI)\r\n");
            printf("  init      - init ESP8266, set STA mode\r\n");
            printf("  test      - send AT test command\r\n");
            printf("  mode <n>  - set mode (0=off,1=STA,2=AP,3=STA+AP)\r\n");
            printf("  connect <ssid> <pwd> - connect WiFi\r\n");
            printf("  disconnect          - disconnect WiFi\r\n");
            printf("  raw <cmd>  - send raw AT command\r\n");
            return 0;
        }
    }

    return Esp8266_GetInfo();
}
SHELL_EXPORT_CMD(SHELL_CMD_PERMISSION(0)|SHELL_CMD_TYPE(SHELL_TYPE_CMD_MAIN), esp8266, esp8266, [cfg|wifi|init|test|mode|connect|disconnect|raw]);
