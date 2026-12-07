import { defineConfig } from 'vite';

// Относительные пути: собранный сайт работает и по адресу имя.github.io/weather-site/,
// и на собственном домене, и просто из папки — без правок под каждый адрес.
export default defineConfig({
  base: './',
});
