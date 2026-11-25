#pragma once
#define USER_SETUP_LOADED 1
#if defined(XPANEL_ST7789)
#define ST7789_DRIVER
#define TFT_WIDTH 240
#define TFT_HEIGHT 320
#define TFT_INVERSION_ON
#else
#define ILI9341_2_DRIVER
#endif
#define TFT_MISO 12
#define TFT_MOSI 13
#define TFT_SCLK 14
#define TFT_CS 15
#define TFT_DC 2
#define TFT_RST -1
#define TFT_BL 21
#define TFT_BACKLIGHT_ON HIGH
#define LOAD_GLCD
#define LOAD_FONT2
#define LOAD_FONT4
#define SPI_FREQUENCY 40000000
#define SPI_READ_FREQUENCY 16000000
#define SUPPORT_TRANSACTIONS

// Touch uses its dedicated SPI bus and the local XPT2046 driver.
#define DISABLE_ALL_LIBRARY_WARNINGS
