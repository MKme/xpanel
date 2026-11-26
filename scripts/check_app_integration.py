"""Require complete maintained panel adapters in every supplied app checkout."""
import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def required_paths(source_root, name):
    if not source_root.is_dir():
        raise SystemExit('Missing requested application checkout: ' + str(source_root))
    if name == 'xtoc':
        required = {
            Path('src/core/panels.ts'), Path('src/core/panelsModel.ts'),
            Path('src/core/panelsData.ts'), Path('src/core/panelsContext.ts'),
            Path('src/core/panelsMap.ts'), Path('src/core/panelsPublish.ts'),
            Path('src/core/usePanelSource.ts'), Path('src/components/PanelAssignmentDialog.tsx'),
            Path('src/components/PanelSetup.tsx'), Path('src/pages/PanelsPage.tsx'),
            Path('src/pages/PanelsManager.tsx'), Path('src/pages/PanelsPage.css'),
        }
        required.update(path.relative_to(source_root) for path in (source_root / 'src/core').glob('panels*.ts') if not path.name.endswith('.test.ts'))
    else:
        required = {Path('modules/panels/panels.js'), Path('styles/modules/panels.css')}
        required.update(path.relative_to(source_root) for path in (source_root / 'modules/shared/panels').glob('*.js'))
        required.update(Path('modules/shared/panels') / name for name in ('panelsClient.js', 'panelsSources.js', 'panelsContext.js', 'panelsPower.js', 'panelsMap.js'))
    return required


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--xtoc', type=Path)
    parser.add_argument('--xcom', type=Path)
    args = parser.parse_args()
    checked = {}
    for name, checkout in (('xtoc', args.xtoc), ('xcom', args.xcom)):
        if checkout is None:
            continue
        source_root = checkout.resolve() / ('xtoc-web' if name == 'xtoc' else 'xcom')
        integration_root = ROOT / 'integrations' / name
        required = required_paths(source_root, name)
        if not integration_root.is_dir():
            raise SystemExit('Missing requested public integration tree: ' + name)
        for relative in sorted(required):
            source, public = source_root / relative, integration_root / relative
            if not source.is_file():
                raise SystemExit('Missing maintained panel source: ' + str(source))
            if not public.is_file():
                raise SystemExit('Public integration omits required source: ' + name + '/' + relative.as_posix())
        compared = 0
        for path in integration_root.rglob('*'):
            if not path.is_file() or path.suffix not in ('.ts', '.tsx', '.js', '.css'):
                continue
            source = source_root / path.relative_to(integration_root)
            if not source.is_file():
                raise SystemExit('Missing maintained application source: ' + str(source))
            if source.read_text(encoding='utf-8-sig').replace('\r\n', '\n') != path.read_text(encoding='utf-8-sig').replace('\r\n', '\n'):
                raise SystemExit('Public integration copy is stale: ' + str(path.relative_to(ROOT)))
            compared += 1
        if compared < len(required):
            raise SystemExit('Requested integration inventory is incomplete: ' + name)
        checked[name] = compared
    if not checked:
        raise SystemExit('Supply at least one existing application checkout.')
    print('PASS: complete maintained integration sources match each supplied application: ' + str(checked))


if __name__ == '__main__':
    main()
