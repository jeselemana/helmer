import { Config } from "@remotion/cli/config";
Config.setConcurrency(4);
Config.setVideoImageFormat("jpeg");
Config.setJpegQuality(97);
Config.setCodec("h264");
Config.setPixelFormat("yuv420p");
Config.setColorSpace("bt709");
Config.setAudioBitrate("320k");
Config.setX264Preset("veryfast");
