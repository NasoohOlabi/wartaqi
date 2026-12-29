import { createInstallPrompt } from '@nasooholabi/sanad-core/pwa'

export const { initializeInstallPrompt, installAvailability, subscribeInstall, install } =
  createInstallPrompt()
