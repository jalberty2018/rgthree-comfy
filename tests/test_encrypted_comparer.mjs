import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const clean = (source) => source.replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "");
function fixture(fail = false) {
    const calls = [], revoked = [], extensions = [];
    class Base {
        properties = {}; widgets = []; size = [300, 300]; type = "Image Comparer Encrypt (rgthree)";
        addCustomWidget(widget) { this.widgets.push(widget); return widget; }
        setSize() {} computeSize() { return [300, 300]; } setDirtyCanvas() {}
        onSerialize() {} onRemoved() {}
        static registerForOverride(comfy, data, cls) { cls.nodeDef = data; }
    }
    let counter = 0;
    const context = vm.createContext({
        RgthreeBaseServerNode: Base,
        RgthreeBaseWidget: class { constructor(name) { this.name = name; } },
        NodeTypesString: { IMAGE_COMPARER: "Image Comparer (rgthree)" },
        addConnectionLayoutSupport() {}, measureText() {}, console, URLSearchParams,
        app: { registerExtension(e) { extensions.push(e); }, canvas: {}, ui: { dialog: { show() {} } } },
        api: { async fetchApi(path, options) {
            calls.push({ path, options });
            return { ok: !fail, blob: async () => ({}), text: async () => "expired" };
        } },
        Image: class { async decode() {} },
        URL: { createObjectURL: () => `blob:${++counter}`, revokeObjectURL: (url) => revoked.push(url) },
    });
    vm.runInContext(clean(read("../web/comfyui/image_comparer.js")), context);
    vm.runInContext(clean(read("../web/comfyui/image_comparer_encrypt.js")) + "\nglobalThis.Encrypt = RgthreeImageComparerEncrypt;", context);
    const node = new context.Encrypt(); node.onNodeCreated();
    return { node, calls, revoked, extensions };
}
const entry = (id) => ({ encrypted_file: `rgcompare/${id}` });

test("shares real comparer batch selection and slide/click mode, ACK after all images received", async () => {
    const f = fixture();
    await f.node.onExecuted({ a_images: [entry("a1"), entry("a2")], b_images: [entry("b")] });
    assert.equal(f.node.properties.comparer_mode, "Slide");
    assert.deepEqual(Array.from(f.node.canvasWidget.value.images, d => d.name), ["A1", "A2", "B1"]);
    assert.deepEqual(Array.from(f.node.canvasWidget.selected, d => d.name), ["A1", "B1"]);
    f.node.properties.comparer_mode = "Click";
    f.node.canvasWidget.setSelected([f.node.canvasWidget.value.images[1], f.node.canvasWidget.value.images[2]]);
    assert.deepEqual(Array.from(f.node.canvasWidget.selected, d => d.name), ["A2", "B1"]);
    assert.ok(f.calls.slice(0, 3).every(c => c.path.includes("/encrypted_comparer/view?") && c.options.cache === "no-store"));
    assert.ok(f.calls.slice(3).every(c => c.path.includes("/encrypted_comparer/ack?") && c.options.method === "POST"));
    f.node.onRemoved(); assert.equal(f.revoked.length, 3);
});

test("serialization contains no image bytes or Blob URLs", async () => {
    const f = fixture(); await f.node.onExecuted({ a_images: [entry("a")] });
    assert.equal(f.node.canvasWidget.serializeValue().images.length, 0);
    const serialized = { widgets_values: ["old"] };
    f.node.onSerialize(serialized);
    assert.equal(serialized.widgets_values[0].images.length, 0);
    assert.ok(!JSON.stringify(serialized).includes("blob:"));
    await f.node.onExecuted({}); assert.equal(f.revoked.length, 1);
});

test("failed transfer does not ACK or leak old images", async () => {
    const f = fixture(true); await f.node.onExecuted({ a_images: [entry("a")] });
    assert.equal(f.calls.length, 1);
    assert.equal(f.node.canvasWidget.value.images.length, 0);
});

test("build source and shipped JS match after import rewriting", () => {
    assert.equal(read("../src_web/comfyui/image_comparer_encrypt.js").replaceAll('from "scripts/', 'from "../../scripts/'),
                 read("../web/comfyui/image_comparer_encrypt.js"));
});
