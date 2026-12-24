"""Rebuild public/fonts from the original OFL and DejaVu fonts.

Subsets carry new names because the Liberation, Carlito and Dancing Script licenses
reserve theirs for unmodified files. Usage: python3 scripts/build-fonts.py <DancingScript[wght].ttf>
"""
import sys
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

base = '/usr/share/fonts/truetype/'
text = 'U+0020-007E,U+00A0-024F,U+0259,U+02B0-02FF,U+0300-036F,U+0370-03FF,U+0400-04FF,U+1E00-1EFF,U+2000-206F,U+2070-209F,U+20A0-20BF,U+2100-214F,U+2150-218F,U+2190-2193,U+2200-22FF,U+25A0-25CF,U+FFFD'
symbols = 'U+2010-2027,U+2030-205E,U+2190-21FF,U+2200-22FF,U+2300-23FF,U+25A0-25FF,U+2600-26FF,U+2700-27BF'
styles = {'Regular': 'regular', 'Bold': 'bold', 'Italic': 'italic', 'BoldItalic': 'bold-italic'}
jobs = []
for source, name in (('liberation/LiberationSans', 'sans'), ('liberation/LiberationSerif', 'serif'), ('crosextra/Carlito', 'humanist'), ('liberation/LiberationMono', 'mono')):
    jobs += [(f'{base}{source}-{s}.ttf', f'{name}-{t}', text) for s, t in styles.items()]
jobs += [(f'{base}dejavu/DejaVuSans.ttf', 'symbols', symbols), (sys.argv[1], 'script', text)]
for source, name, chars in jobs:
    font = TTFont(source)
    if 'fvar' in font:
        font = instancer.instantiateVariableFont(font, {'wght': 500})
    o = subset.Options()
    o.hinting = False
    o.notdef_outline = True
    o.layout_features = []
    o.name_IDs = ['*']
    o.drop_tables += ['GSUB', 'GPOS', 'kern', 'GDEF', 'FFTM', 'DSIG', 'STAT']
    s = subset.Subsetter(o)
    s.populate(unicodes=subset.parse_unicodes(chars))
    s.subset(font)
    label = 'Contract ' + name.replace('-', ' ').title()
    for n in font['name'].names:
        if n.nameID in (1, 3, 4, 16): n.string = label
        if n.nameID == 6: n.string = label.replace(' ', '')
    font['name'].names = [n for n in font['name'].names if n.nameID in (0, 1, 2, 3, 4, 5, 6, 13, 14)]
    font.save(f'public/fonts/{name}.ttf')
