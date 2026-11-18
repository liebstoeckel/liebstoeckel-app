// A picture imported by a slide is the URL the build gives it.
declare module "*.svg" {
  const url: string;
  export default url;
}
