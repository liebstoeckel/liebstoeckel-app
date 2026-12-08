import { describe, expect, test } from "bun:test";
import { esc, kid, parseXml, rawElement, textOf, XmlError } from "./xml";

describe("the XML reader", () => {
  test("refuses any document type declaration", () => {
    expect(() => parseXml('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><x>&a;</x>')).toThrow(XmlError);
    expect(() => parseXml('<!DOCTYPE x SYSTEM "file:///etc/passwd"><x/>')).toThrow(XmlError);
    expect(() => parseXml("<x>&ext;</x>")).toThrow(XmlError);
  });

  test("reads the predefined entities and character references", () => {
    const x = parseXml('<x a="&lt;&amp;&quot;">&#65;&#x42;&gt;<![CDATA[<raw>]]></x>');
    expect(x.attrs.a).toBe('<&"');
    expect(textOf(x)).toBe("AB><raw>");
    expect(() => parseXml("<x>&#0;</x>")).toThrow(XmlError);
  });

  test("gives known namespaces fixed prefixes, whatever the file chose", () => {
    const x = parseXml('<pp:sld xmlns:pp="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:dm="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:rr="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dm:blip rr:embed="rId1"/></pp:sld>');
    expect(x.name).toBe("p:sld");
    expect(kid(x, "a:blip")!.attrs["r:embed"]).toBe("rId1");
  });

  test("refuses malformed documents", () => {
    for (const bad of ["<x>", "<x></y>", "<x a=1/>", "<x/><y/>", "<x a='1' a='2'/>", "<p:x/>", "text<x/>"]) expect(() => parseXml(bad)).toThrow(XmlError);
  });

  test("an element's source stands on its own with the declarations it needs", () => {
    const src = '<r xmlns:p="urn:p" xmlns:q="urn:q"><p:a q:b="1"><p:c/></p:a></r>';
    const raw = rawElement(src, kid(parseXml(src), "p:a")!);
    expect(raw).toBe('<p:a xmlns:p="urn:p" xmlns:q="urn:q" q:b="1"><p:c/></p:a>');
    expect(parseXml(raw).name).toBe("p:a");
  });

  test("escapes text and drops characters XML cannot hold", () => {
    expect(esc(`<a&"'>\u0001`)).toBe("&lt;a&amp;&quot;&apos;&gt;");
  });
});
