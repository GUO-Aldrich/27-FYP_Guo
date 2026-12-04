#ifndef __ESP8266_H
#define __ESP8266_H

#include "main.h"
#include "usart.h"
#include <stdint.h>

#define ESP8266_UART_HANDLE   huart3

#define ESP8266_RX_BUF_SIZE   512
#define ESP8266_TX_TIMEOUT_MS 500
#define ESP8266_WAIT_TIMEOUT_MS 2000

typedef enum {
    ESP_OK = 0,
    ESP_ERR_TIMEOUT,
    ESP_ERR_NO_RESPONSE,
    ESP_ERR_BUSY,
    ESP_ERR_UNKNOWN
} Esp8266_Status_t;

typedef void (*Esp8266_YieldCb)(void);

void Esp8266_Init(void);
void Esp8266_SetYieldCb(Esp8266_YieldCb cb);
Esp8266_Status_t Esp8266_SendAT(const char *cmd, const char *expected, char *resp_buf, uint16_t resp_size, uint32_t timeout_ms);
Esp8266_Status_t Esp8266_CheckOK(void);
Esp8266_Status_t Esp8266_SetMode(uint8_t mode);
Esp8266_Status_t Esp8266_ScanAPs(void);
Esp8266_Status_t Esp8266_ConnectAP(const char *ssid, const char *password);
Esp8266_Status_t Esp8266_DisconnectAP(void);

#endif /* __ESP8266_H */