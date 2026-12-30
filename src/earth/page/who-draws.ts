/** Who draws the town: the app's own scene (../scene) while it can be had, else this page. */
export class WhoDraws<App extends { readonly covers: boolean }, Asked> {
  /** The app's scene, once its script is there. */
  app: App | undefined;

  constructor(
    /** The switch of the address. */
    private inApp: boolean,
    /** Has this page's loader fetch what a view needs. */
    private readonly load: (asked: Asked) => void,
    /** The page takes over. */
    private readonly onOwn: () => void,
  ) {}

  /** The app's scene draws, or will: this page's own buildings are not loaded. */
  get byApp() {
    return this.inApp;
  }

  /** The app's scene is all that is seen of the ground: what stands for the town from afar, the page's
   * blocks, is not needed under it. */
  get covered() {
    return !!this.app?.covers;
  }

  /** The visitor looks there, or will. */
  see(asked: Asked) {
    if (!this.inApp) this.load(asked);
  }

  /** Opens the app's scene; without its script this page draws. */
  async open(script: () => Promise<App>) {
    try {
      const app = await script();
      if (this.inApp) this.app = app;
    } catch (error) {
      console.warn('scene', error);
      this.own();
    }
    return this.app;
  }

  /** This page draws for the rest of the visit. */
  own() {
    if (!this.inApp) return;
    this.inApp = false;
    this.app = undefined;
    this.onOwn();
  }
}
